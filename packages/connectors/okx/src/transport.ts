import { AdapterError } from "@heads-up/contracts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createHmac } from "node:crypto"
import {
  decode,
  Envelope,
  failure,
  providerError,
  record,
  type Row,
  text,
} from "./codec"

export interface OkxConfig {
  readonly profile: "global-demo" | "eea-demo"
  readonly apiKey: string
  readonly secretKey: string
  readonly passphrase: string
}
export interface OkxDependencies {
  readonly fetch?: typeof fetch
  readonly now?: () => number
}
export interface Client {
  readonly now: () => number
  readonly request: (
    method: "GET" | "POST",
    path: string,
    query?: ReadonlyArray<readonly [string, string]>,
    body?: Row,
    authenticated?: boolean,
    candle?: boolean,
  ) => Effect.Effect<ReadonlyArray<unknown>, AdapterError>
  readonly get: (
    path: string,
    query?: ReadonlyArray<readonly [string, string]>,
    authenticated?: boolean,
  ) => Effect.Effect<ReadonlyArray<unknown>, AdapterError>
  readonly post: (
    path: string,
    body: Row,
  ) => Effect.Effect<ReadonlyArray<unknown>, AdapterError>
  readonly synchronize: () => Effect.Effect<void, AdapterError>
  readonly close: () => Effect.Effect<void>
}
export const checked = <A>(fn: () => A): Effect.Effect<A, AdapterError> =>
  Effect.try({
    try: fn,
    catch: (error) =>
      Schema.is(AdapterError)(error)
        ? error
        : failure("NO_DATA", "Invalid OKX data"),
  })

/** The URL and demo header cannot be overridden by config, dependencies or caller headers. */
export function createClient(
  config: OkxConfig,
  dependencies: OkxDependencies = {},
): Client {
  const fetcher = dependencies.fetch ?? globalThis.fetch
  const now = dependencies.now ?? Date.now
  const origin = config.profile === "global-demo"
    ? "https://openapi.okx.com"
    : config.profile === "eea-demo"
    ? "https://eea.okx.com"
    : undefined
  const controllers = new Set<AbortController>()
  let offset = 0
  let stopped = false
  let lastSyncAt = 0
  let resyncing: Promise<void> | undefined
  // Long-lived signed sessions re-check the offset lazily; OKX rejects >30 s skew.
  const resync = () => {
    if (resyncing) return
    const before = now()
    resyncing = Effect
      .runPromise(request("GET", "/api/v5/public/time"))
      .then(data => {
        const row = record(data[0])
        const time = text(row, "ts")
        if (
          data.length === 1
          && /^\d+$/.test(time)
          && Number.isSafeInteger(Number(time))
        ) {
          offset = Number(time) - Math.floor((before + now()) / 2)
          lastSyncAt = now()
        }
      })
      .catch(
        () => {
          /* A failed refresh keeps the prior offset; a stale signature surfaces as AUTH_REQUIRED. */
        },
      )
      .finally(() => {
        resyncing = undefined
      })
  }
  const validate = () => {
    if (origin === undefined) {
      throw failure(
        "UNSUPPORTED",
        "Only the pinned global-demo and eea-demo profiles are supported",
        "not_sent",
      )
    }
  }
  const request = (
    method: "GET" | "POST",
    path: string,
    query: ReadonlyArray<readonly [string, string]> = [],
    body?: Row,
    authenticated = false,
    candle = false,
  ) =>
    Effect.tryPromise({
      // Native fetch, abort and signing bytes are confined to this REST transport adapter.
      // @effect-diagnostics-next-line asyncFunction:off
      try: async (signal): Promise<ReadonlyArray<unknown>> => {
        validate()
        const write = method === "POST"
        if (stopped) {
          throw failure(
            "TRANSPORT",
            "OKX adapter is disconnected",
            write ? "not_sent" : null,
          )
        }
        if (
          authenticated
          && (!config.apiKey || !config.secretKey || !config.passphrase)
        ) {
          throw failure(
            "AUTH_REQUIRED",
            "OKX demo credentials are required",
            write ? "not_sent" : null,
          )
        }
        if (authenticated && now() - lastSyncAt > 300_000) resync()
        const requestPath = path + (query.length
          ? `?${
            new URLSearchParams(query.map(([key, value]) => [key, value]))
              .toString()
          }`
          : "")
        // Sign and send the same native JSON bytes; re-encoding after signing changes authentication.
        // @effect-diagnostics-next-line preferSchemaOverJson:off
        const serialized = body === undefined ? "" : JSON.stringify(body)
        const headers: Record<string, string> = {
          "x-simulated-trading": "1",
          "Content-Type": "application/json",
        }
        if (authenticated) {
          // OKX requires this exact UTC ISO timestamp in the signed prehash and HTTP header.
          // @effect-diagnostics-next-line globalDateInEffect:off
          const time = new Date(now() + offset).toISOString()
          headers["OK-ACCESS-KEY"] = config.apiKey
          headers["OK-ACCESS-PASSPHRASE"] = config.passphrase
          headers["OK-ACCESS-TIMESTAMP"] = time
          headers["OK-ACCESS-SIGN"] = createHmac("sha256", config.secretKey)
            .update(time + method + requestPath + serialized)
            .digest("base64")
        }
        const controller = new AbortController()
        controllers.add(controller)
        // The native abort deadline belongs to the fetch resource and is cleared in finally.
        // @effect-diagnostics-next-line globalTimersInEffect:off
        const timer = setTimeout(() => controller.abort(), 10_000)
        try {
          const response = await fetcher(
            `${origin}${requestPath}`,
            {
              method,
              headers,
              ...(body === undefined ? {} : { body: serialized }),
              signal: AbortSignal.any([signal, controller.signal]),
              redirect: "error",
            },
          )
          if (!response.ok) {
            const diagnosticQuery = new URLSearchParams(
              query.filter(([key, value]) =>
                (
                  path.startsWith("/api/v5/public/")
                  || path === "/api/v5/market/ticker"
                  || path === "/api/v5/market/tickers"
                )
                && ["instType", "instFamily", "instId", "uly"].includes(key)
                && /^[A-Za-z0-9_.:-]{0,64}$/.test(value)
              ).map(([key, value]) => [key, value]),
            )
              .toString()
            let suffix = ""
            try {
              const errorEnvelope = decode(Envelope, await response.json())
              if (/^\d{1,10}$/.test(errorEnvelope.code)) {
                suffix = ` (${errorEnvelope.code})`
              }
            } catch {
              // Malformed response bodies are never echoed to users.
            }
            throw failure(
              response.status === 429
                ? "RATE_LIMIT"
                : response.status === 401
                ? "AUTH_REQUIRED"
                : response.status === 403
                ? "PERMISSION"
                : "TRANSPORT",
              `OKX HTTP ${response.status}${suffix} ${path}${
                diagnosticQuery ? `?${diagnosticQuery}` : ""
              }`,
              write
                ? (response.status >= 500 || response.status === 408
                  ? "unknown"
                  : "not_sent")
                : null,
            )
          }
          let envelope: typeof Envelope.Type
          try {
            envelope = decode(Envelope, await response.json())
          } catch {
            throw failure(
              "NO_DATA",
              "Invalid OKX response envelope",
              write ? "unknown" : null,
            )
          }
          if (!/^\d{1,10}$/.test(envelope.code)) {
            throw failure(
              "NO_DATA",
              "Invalid OKX response code",
              write ? "unknown" : null,
            )
          }
          if (write && envelope.code === "50004") {
            throw failure(
              "TRANSPORT",
              "OKX request timed out; reconcile before any further action",
              "unknown",
            )
          }
          if (!candle) {
            for (const value of envelope.data) {
              let row: Row
              try {
                row = record(value)
              } catch {
                throw failure(
                  "NO_DATA",
                  "Invalid OKX response item",
                  write ? "unknown" : null,
                )
              }
              if ("sCode" in row) {
                if (
                  typeof row.sCode !== "string" || !/^\d{1,10}$/.test(row.sCode)
                ) {
                  throw failure(
                    "NO_DATA",
                    "Invalid OKX item code",
                    write ? "unknown" : null,
                  )
                }
                if (row.sCode === "50004" && write) {
                  throw failure(
                    "TRANSPORT",
                    "OKX item timed out; reconcile before any further action",
                    "unknown",
                  )
                }
                if (row.sCode !== "0") throw providerError(row.sCode, write)
              }
            }
          }
          if (envelope.code !== "0") throw providerError(envelope.code, write)
          return envelope.data
        } catch (error) {
          if (Schema.is(AdapterError)(error)) throw error
          throw failure(
            "TRANSPORT",
            "OKX transport failed",
            write ? "unknown" : null,
          )
        } finally {
          clearTimeout(timer)
          controllers.delete(controller)
        }
      },
      catch: (error) =>
        Schema.is(AdapterError)(error)
          ? error
          : failure(
            "TRANSPORT",
            "OKX request setup failed",
            method === "POST" ? "not_sent" : null,
          ),
    })
  return {
    now,
    request,
    get: (
      path: string,
      query: ReadonlyArray<readonly [string, string]> = [],
      authenticated = false,
    ) => request("GET", path, query, undefined, authenticated),
    post: (path: string, body: Row) => request("POST", path, [], body, true),
    synchronize: () =>
      Effect.gen(function*() {
        yield* checked(() => {
          validate()
          stopped = false
        })
        const before = now()
        const data = yield* request("GET", "/api/v5/public/time")
        yield* checked(() => {
          const row = record(data[0])
          const time = text(row, "ts")
          if (
            data.length !== 1
            || !/^\d+$/.test(time)
            || !Number.isSafeInteger(Number(time))
          ) throw failure("NO_DATA", "Invalid OKX server time")
          offset = Number(time) - Math.floor((before + now()) / 2)
          lastSyncAt = now()
        })
      }),
    close: () =>
      Effect.sync(() => {
        stopped = true
        for (const controller of controllers) controller.abort()
        controllers.clear()
      }),
  }
}
