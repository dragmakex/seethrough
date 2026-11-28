/** @effect-diagnostics asyncFunction:skip-file */
// Web Request/Response streaming and Promise conversion stay in the HTTP adapter.
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as HttpRouter from "effect/unstable/http/HttpRouter"
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest"
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse"
import {
  InstrumentRef,
  Intent,
  PositiveDecimal,
} from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import {
  ConfirmRequest,
  IntentRequest,
  PairRequest,
} from "../../packages/contracts/src/platform"
import {
  DiscoveryRequest,
  HistoryRequest,
  type MarketDataService,
} from "../../packages/contracts/src/research"
import type { PlatformApplication } from "./application"
import { encodeJson, parseJson } from "./json"

export interface NewsRoutes {
  handle(
    sessionId: string,
    path: string,
    method: string,
    body: unknown,
  ): Effect.Effect<unknown, { code: string; message: string }>
  webhook(
    headers: Headers,
    body: unknown,
  ): Effect.Effect<unknown, { code: string; message: string }>
  tick(): Effect.Effect<unknown, { code: string; message: string }>
  authenticateCron(
    token: string,
  ): Effect.Effect<unknown, { code: string; message: string }>
}
const strict = { onExcessProperty: "error" } as const
export const decode = <A>(schema: Schema.Decoder<A>, input: unknown) =>
  Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(input, strict),
    catch: () =>
      new PlatformError({
        code: "REJECTED",
        message: "Request does not match the canonical schema",
      }),
  })
const json = (value: unknown, status = 200) =>
  new Response(encodeJson(value), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })
const body = (request: Request) =>
  Effect
    .tryPromise({
      try: async signal => {
        if (!request.body) return {}
        const reader = request.body.getReader(), parts: Uint8Array[] = []
        let size = 0
        const abort = () => {
          void reader.cancel().catch(() => {})
        }
        signal.addEventListener("abort", abort, { once: true })
        try {
          while (true) {
            if (signal.aborted) throw new Error("Body read interrupted")
            const next = await reader.read()
            if (next.done) break
            size += next.value.byteLength
            if (size > 65_536) throw new Error("Request body too large")
            parts.push(next.value)
          }
          const bytes = new Uint8Array(size)
          let offset = 0
          for (const part of parts) {
            bytes.set(part, offset)
            offset += part.byteLength
          }
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
          return text.length ? parseJson(text) as unknown : {}
        } finally {
          signal.removeEventListener("abort", abort)
          await reader.cancel()
          reader.releaseLock()
        }
      },
      catch: () =>
        new PlatformError({
          code: "REJECTED",
          message: "Invalid or oversized JSON body",
        }),
    })
    .pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError(() =>
        new PlatformError({
          code: "REJECTED",
          message: "Invalid, oversized or timed-out JSON body",
        })
      ),
    )
export function createHttpApi(
  options: {
    app: PlatformApplication
    markets: ReadonlyMap<string, MarketDataService>
    news: NewsRoutes
    origins: ReadonlySet<string>
    source: (request: Request) => string
  },
) {
  const { app, markets, news, origins, source } = options
  const healthBuckets = new Map<string, { minute: number; count: number }>()
  const dispatch = (request: Request) =>
    Effect
      .gen(function*() {
        const url = new URL(request.url),
          path = url.pathname,
          method = request.method
        const origin = request.headers.get("origin")
        if (origin && !origins.has(origin)) {
          return json(
            { code: "PERMISSION", message: "Origin not allowed" },
            403,
          )
        }
        if (method === "OPTIONS") return new Response(null, { status: 204 })
        if (path === "/healthz" && method === "GET") {
          const key = source(request),
            minute = Math.floor((yield* Clock.currentTimeMillis) / 60_000),
            previous = healthBuckets.get(key)
          if (previous?.minute === minute && previous.count >= 60) {
            return json(
              { code: "RATE_LIMIT", message: "Health rate limit" },
              429,
            )
          }
          if (healthBuckets.size > 1000) healthBuckets.clear()
          healthBuckets.set(key, {
            minute,
            count: previous?.minute === minute ? previous.count + 1 : 1,
          })
          return json({ ok: true })
        }
        if (path === "/internal/news/tick" && method === "POST") {
          yield* news.authenticateCron(
            (request.headers.get("authorization") ?? "").replace(
              /^Bearer /,
              "",
            ),
          )
          return json(yield* news.tick())
        }
        if (path === "/v1/telegram/webhook" && method === "POST") {
          return json(
            yield* news.webhook(request.headers, yield* body(request)),
          )
        }
        if (path === "/v1/pair" && method === "POST") {
          const input = yield* decode(PairRequest, yield* body(request))
          return json(
            yield* app.auth.pair(input.code, source(request)).pipe(Effect
              .mapError(error =>
                new PlatformError({
                  code: "PAIRING_INVALID",
                  message: error.message,
                })
              )),
          )
        }
        const session = yield* app
          .auth
          .authenticate(
            (request.headers.get("authorization") ?? "").replace(
              /^Bearer /,
              "",
            ),
          )
          .pipe(Effect.mapError(error =>
            new PlatformError({
              code: "SESSION_AUTH_REQUIRED",
              message: error.message,
            })
          ))
        if (path === "/v1/session" && method === "DELETE") {
          yield* app.auth.revoke(session.id)
          return json({ ok: true })
        }
        if (path === "/v1/state" && method === "GET") {
          return json(
            yield* app.snapshot(session.id),
          )
        }
        if (path.startsWith("/v1/news")) {
          return json(
            yield* news.handle(
              session.id,
              path === "/v1/news/reads"
                ? path + url.search
                : path,
              method,
              method === "GET" ? {} : yield* body(request),
            ),
          )
        }
        if (path === "/v1/intents" && method === "POST") {
          return json(
            yield* app.respond(
              session.id,
              yield* decode(IntentRequest, yield* body(request)),
            ),
          )
        }
        if (path === "/v1/proposals" && method === "POST") {
          return json(
            yield* app.propose(
              session.id,
              yield* decode(Intent, yield* body(request)),
            ),
          )
        }
        const approval = /^\/v1\/proposals\/([^/]+)\/(confirm|reject)$/.exec(
          path,
        )
        if (approval && method === "POST") {
          if (approval[2] === "reject") {
            yield* app.policy.reject(session.id, approval[1]!)
            return json({ ok: true })
          }
          const input = yield* decode(ConfirmRequest, yield* body(request))
          return json(
            yield* app.policy.confirm(
              session.id,
              approval[1]!,
              input,
              request.headers.get("idempotency-key") ?? "",
            ),
          )
        }
        if (path.startsWith("/v1/orders/") && method === "GET") {
          return json(
            yield* app.policy.receipt(session.id, path.slice(11)),
          )
        }
        if (path === "/v1/alerts") {
          if (method === "GET") {
            return json(
              yield* app.policy.refreshAlerts(session.id),
            )
          }
          if (method === "POST") {
            return json(
              yield* app.policy.setAlert(
                session.id,
                yield* decode(
                  Schema.Struct({
                    instrument: InstrumentRef,
                    direction: Schema.Literals(["above", "below"]),
                    price: PositiveDecimal,
                  }),
                  yield* body(request),
                ),
              ),
            )
          }
        }
        if (path.startsWith("/v1/alerts/") && method === "DELETE") {
          yield* app.policy.deleteAlert(session.id, path.slice(11))
          return json({ ok: true })
        }
        if (path.startsWith("/v1/alerts/") && method === "GET") {
          return json(
            yield* app.policy.getAlert(session.id, path.slice(11)),
          )
        }
        if (path === "/v1/venues" && method === "GET") {
          const state = yield* app.snapshot(session.id)
          return json({
            venues: state.venues,
            readiness: state.readiness,
            marketData: [...markets.values()].map(market =>
              market.capabilities
            ),
          })
        }
        const venue = url.searchParams.get("venue")
        if (
          path === "/v1/positions" && !venue && method === "GET"
        ) return json((yield* app.snapshot(session.id)).positions)
        const broker = venue ? app.brokers.get(venue) : undefined
        if (!broker) {
          return yield* new PlatformError({
            code: "UNSUPPORTED",
            message: "Select a registered venue",
          })
        }
        if (method !== "GET") {
          return json({
            code: "NOT_FOUND",
            message: "Route not found",
          }, 404)
        }
        if (path === "/v1/account") return json(yield* broker.account())
        if (path === "/v1/positions") return json(yield* broker.positions())
        if (path === "/v1/orders") return json(yield* broker.orders())
        if (path === "/v1/instruments") {
          const query = url.searchParams.get("query") ?? ""
          if (query.length > 256) {
            return yield* new PlatformError({
              code: "REJECTED",
              message: "Instrument query exceeds bounds",
            })
          }
          const kindValue = url.searchParams.get("kind")
          const kind = kindValue === "stock"
              || kindValue === "spot"
              || kindValue === "option"
            ? kindValue
            : undefined
          return json(
            yield* broker.search({
              text: query,
              limit: 50,
              ...(kind ? { kind } : {}),
              ...(url.searchParams.has("expiry")
                  || url.searchParams.has("underlying")
                ? {
                  option: {
                    ...(url.searchParams.has("expiry")
                      ? { expiry: url.searchParams.get("expiry")! }
                      : {}),
                    ...(url.searchParams.has("underlying")
                      ? { underlying: url.searchParams.get("underlying")! }
                      : {}),
                  },
                }
                : {}),
            }),
          )
        }
        if (path === "/v1/quote") {
          return json(
            yield* broker.quote(
              yield* decode(InstrumentRef, {
                venue,
                id: url.searchParams.get("instrumentId"),
              }),
            ),
          )
        }
        const market = markets.get(venue!)
        if (!market) {
          return yield* new PlatformError({
            code: "UNSUPPORTED",
            message: "Read-only market research is unavailable for this venue",
          })
        }
        if (path === "/v1/history") {
          return json(
            yield* market.history(
              yield* decode(HistoryRequest, {
                instrument: {
                  venue,
                  id: url.searchParams.get("instrumentId"),
                },
                range: url.searchParams.get("range") ?? "1m",
                interval: url
                  .searchParams
                  .get("interval") ?? "1d",
              }),
            ),
          )
        }
        if (path === "/v1/discovery") {
          return json(
            yield* market.discover(
              yield* decode(DiscoveryRequest, {
                venue,
                kind: url.searchParams.get("kind"),
                scope: url
                  .searchParams
                  .get("scope") ?? "",
                metric: url.searchParams.get("metric"),
                window: url.searchParams.get("window") ?? "24h",
                limit: Number(url.searchParams.get("limit") ?? 20),
                ...(url.searchParams.has("underlying")
                  ? { underlying: url.searchParams.get("underlying") }
                  : {}),
                ...(url.searchParams.has("expiry")
                  ? { expiry: url.searchParams.get("expiry") }
                  : {}),
              }),
            ),
          )
        }
        return json({ code: "NOT_FOUND", message: "Route not found" }, 404)
      })
      .pipe(Effect.catch(error =>
        Effect.succeed(json(
          {
            code: error.code === "SESSION_AUTH_REQUIRED"
              ? "AUTH_REQUIRED"
              : error.code === "AUTH_REQUIRED"
              ? "BROKER_AUTH_REQUIRED"
              : error.code,
            message: error.message,
          },
          error.code === "SESSION_AUTH_REQUIRED"
            ? 401
            : error.code === "PERMISSION"
            ? 403
            : error.code === "RATE_LIMIT"
            ? 429
            : 400,
        ))
      ))
  const routes = HttpRouter
    .add(
      "*",
      "/*",
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        return HttpServerResponse.fromWeb(
          yield* dispatch(request.source as Request),
        )
      }),
    )
    .pipe(Layer.provide(HttpRouter.disableLogger))
  const web = HttpRouter.toWebHandler(routes)
  const handler = async (request: Request) => {
    const response = await web.handler(request)
    const headers = new Headers(response.headers),
      origin = request.headers.get("origin")
    if (origin && origins.has(origin)) {
      headers.set("access-control-allow-origin", origin)
      headers.set("vary", "Origin")
      headers.set("access-control-allow-methods", "GET,POST,PUT,DELETE,OPTIONS")
      headers.set(
        "access-control-allow-headers",
        "authorization,content-type,idempotency-key",
      )
    }
    return new Response(response.body, { status: response.status, headers })
  }
  return { handler, dispose: web.dispose }
}
