/** @effect-diagnostics asyncFunction:skip-file */
/** @effect-diagnostics nodeBuiltinImport:skip-file */
/** @effect-diagnostics preferSchemaOverJson:skip-file */
/** @effect-diagnostics newPromise:skip-file */

import { type ServerWebSocket } from "bun"
import { afterEach, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PlatformError } from "../../packages/contracts/src/errors"
import { createAuthentication } from "./auth"
import type { EventsAdapter, SocketData } from "./events"
import { NewsError, type NewsService } from "./news/service"
import type { RuntimeResources } from "./runtime"
import { createStore } from "./store"
import { attachPersonalAccounts } from "./tenants"
import { createVoice } from "./voice"

let origin = "https://glasses.example"
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const firstId = "A".repeat(22), secondId = "B".repeat(22)
const challenge = "C".repeat(32)
const credentials = (who: string) => ({
  apiKey: `api-key-${who}`,
  apiSecret: `secret-value-${who}`,
  passphrase: `phrase-${who}`,
})
const request = (path: string, token?: string, body?: unknown) =>
  new Request(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

function fixture(
  options: {
    limit?: number
    noKey?: boolean
    production?: boolean
    profile?: string
  } = {},
) {
  const master = "0123456789abcdef".repeat(4)
  const directory = mkdtempSync(join(tmpdir(), "personal-account-test-"))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  let sequence = 0, clock = 1_800_000_000_000, detachFailure = false
  const opened: string[] = [],
    closed: string[] = [],
    ticks: string[] = [],
    validations: string[] = []
  const environments: Readonly<Record<string, string | undefined>>[] = []
  const webhooks: { account: string; body: unknown }[] = [],
    detached: string[] = []
  const runtime = (
    account: string,
    path: string,
    id: string,
  ): Effect.Effect<RuntimeResources, PlatformError, Scope.Scope> =>
    Effect.gen(function*() {
      const store = yield* Effect.acquireRelease(
        Effect.sync(() => createStore(path)),
        value =>
          Effect.sync(() => {
            closed.push(account)
            value.close()
          }),
      )
      opened.push(account)
      store.db.exec(
        "CREATE TABLE IF NOT EXISTS test_link(chat_id TEXT PRIMARY KEY)",
      )
      const auth = createAuthentication(
        store,
        () => clock,
        () => `session-${++sequence}`,
      )
      const source = new WeakMap<Request, string>()
      const news: NewsService = {
        handle: () => Effect.succeed({ account }),
        inbox: () => Effect.succeed([]),
        searchNews: () => Effect.succeed([]),
        voice: () => Effect.succeed({ kind: "text", text: account }),
        recordResearchEvidence: () => Effect.void,
        readiness: () =>
          Effect.succeed({
            scheduler: true,
            search: true,
            sources: true,
            telegram: true,
            missing: [],
            lastFailure: null,
          }),
        authenticateCron: token =>
          token === "cron-private"
            ? Effect.void
            : Effect.fail(
              new NewsError({
                code: "NEWS_CRON_AUTH",
                message: "Invalid scheduler token",
              }),
            ),
        tick: () =>
          Effect.sync(() => {
            ticks.push(account)
            return { status: "completed", searched: 1, accepted: 1 }
          }),
        linkedChatId: () =>
          Effect.sync(() =>
            store
              .db
              .query<{ chat_id: string }, []>("SELECT chat_id FROM test_link")
              .get()
              ?.chat_id ?? null
          ),
        detachTelegram: chat =>
          Effect.gen(function*() {
            if (account === "owner" && detachFailure) {
              return yield* new NewsError({
                code: "STORAGE",
                message: "Unable to detach",
              })
            }
            yield* Effect.sync(() => {
              detached.push(`${account}:${chat}`)
              store.db.query("DELETE FROM test_link WHERE chat_id=?").run(chat)
            })
          }),
        webhook: (_headers, body) =>
          Effect.sync(() => {
            webhooks.push({ account, body })
            const input = body as {
              message?: { text?: string; chat: { id: number } }
            }
            if (id && input.message?.text === `/start ${id}_${challenge}`) {
              store
                .db
                .query("INSERT OR IGNORE INTO test_link(chat_id) VALUES(?)")
                .run(String(input.message.chat.id))
            }
            return { ok: true as const }
          }),
      }
      const sockets = new Set<ServerWebSocket<SocketData>>()
      const events: EventsAdapter = {
        data: () => ({
          sessionId: null,
          venue: null,
          voice: createVoice(),
          requestId: null,
          processing: false,
          closed: false,
          controller: new AbortController(),
          authTimer: undefined,
          captureTimer: undefined,
          ending: false,
          queued: [],
          queuedBytes: 0,
        }),
        websocket: {
          open: ws => {
            sockets.add(ws)
          },
          message: (ws, value) => {
            const frame = typeof value === "string"
              ? JSON.parse(value) as { type: string; token?: string }
              : { type: "audio" }
            if (frame.type === "auth") {
              void Effect
                .runPromise(
                  auth.authenticate(frame.token!).pipe(
                    Effect.tap(session =>
                      Effect.sync(() => {
                        ws.data.sessionId = session.id
                        ws.send(JSON.stringify({ account, type: "state" }))
                      })
                    ),
                  ),
                )
                .catch(() => {
                  ws.close(1008, "Invalid session")
                })
            } else ws.send(JSON.stringify({ account, type: frame.type }))
          },
          close: ws => {
            sockets.delete(ws)
          },
        },
        refresh: () => Promise.resolve(),
        close: () => {
          for (const ws of sockets) ws.close(1001, "Stopping")
        },
      }
      yield* Effect.addFinalizer(() => Effect.sync(() => events.close()))
      const pairing = yield* auth.issuePairing()
      const ownerSession = yield* auth.pair(pairing.code, "fixture")
      return {
        auth,
        news,
        events,
        source,
        pairing,
        ownerToken: ownerSession.token,
        origins: new Set([origin]),
        tick: () => Effect.void,
        handler: async incoming => {
          if (new URL(incoming.url).pathname === "/v1/pair") {
            return Response.json({ account: "owner" })
          }
          const exit = await Effect.runPromise(
            Effect.exit(auth
              .authenticate((incoming
                .headers
                .get("authorization") ?? "")
                .replace(/^Bearer /, ""))),
          )
          return Exit.isSuccess(exit)
            ? Response.json({
              account,
              path: new URL(incoming.url).pathname,
              source: source.get(incoming),
            })
            : Response.json({ code: "AUTH_REQUIRED" }, { status: 401 })
        },
      }
    })
  const env = {
    DATA_DIR: directory,
    PERSONAL_ACCOUNTS_KEY: options.noKey ? undefined : master,
    PERSONAL_ACCOUNTS_LIMIT: String(options.limit ?? 100),
    NODE_ENV: options.production ? "production" : "test",
    PUBLIC_ORIGIN: options.production ? "https://glasses.example" : undefined,
    OKX_PROFILE: options.profile ?? "global-demo",
    OKX_API_KEY: "operator-key",
    OKX_API_SECRET: "operator-secret",
    OKX_API_PASSPHRASE: "operator-phrase",
    TELEGRAM_OWNER_USER_ID: "42",
    TELEGRAM_WEBHOOK_SECRET: "hook-private",
  }
  let tenantSequence = 0
  const start = async () => {
    const scope = await Effect.runPromise(Scope.make())
    cleanups.push(() => Effect.runPromise(Scope.close(scope, Exit.void)))
    const gateway = await Effect.runPromise(
      Effect
        .gen(function*() {
          const core = yield* runtime(
            "owner",
            join(directory, "owner.sqlite"),
            "",
          )
          return yield* attachPersonalAccounts(core, env, childEnv => {
            environments.push(childEnv)
            return runtime(
              childEnv.PERSONAL_ACCOUNT_ID!,
              join(childEnv.DATA_DIR!, "trading.sqlite"),
              childEnv.PERSONAL_ACCOUNT_ID!,
            )
          }, {
            now: () => clock,
            tenantId: () => (++tenantSequence === 1 ? firstId : secondId),
            validate: supplied =>
              Effect.gen(function*() {
                validations.push(supplied.apiKey)
                if (
                  supplied.apiSecret !== `secret-value-${
                      supplied
                        .apiKey
                        .slice(8)
                    }` || supplied.passphrase !== `phrase-${
                      supplied
                        .apiKey
                        .slice(8)
                    }`
                ) {
                  return yield* new PlatformError({
                    code: "AUTH",
                    message: `DO NOT LEAK ${supplied.apiSecret}`,
                  })
                }
                return `account:${supplied.apiKey}`
              }),
          })
        })
        .pipe(Scope.provide(scope)),
    )
    return {
      gateway,
      stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    }
  }
  const connect = async (
    gateway: RuntimeResources,
    who: string,
    body: unknown = credentials(who),
  ) => {
    const incoming = request("/v1/connect/okx", undefined, body)
    // The production web handler reads the caller through the wrapped request's
    // `.source`; mirror that here so the rate limit maps the recorded caller.
    gateway.source.set(incoming, `source:${who}`)
    const wrapped = Reflect.construct(Request, [incoming.url, {
      method: incoming.method,
      headers: incoming.headers,
      body: await incoming.clone().text(),
      signal: incoming.signal,
    }])
    gateway.source.set(wrapped, `source:${who}`)
    return gateway.handler(wrapped)
  }
  const telegram = (
    chat: number,
    text = "/status",
    secret = "hook-private",
    from = chat,
  ) =>
    new Request(`${origin}/v1/telegram/webhook`, {
      method: "POST",
      headers: {
        "x-telegram-bot-api-secret-token": secret,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        update_id: ++sequence,
        message: {
          from: { id: from, is_bot: false },
          chat: { id: chat, type: "private" },
          text,
        },
      }),
    })
  return {
    start,
    connect,
    telegram,
    opened,
    closed,
    ticks,
    validations,
    environments,
    webhooks,
    detached,
    advance: () => {
      clock += 600_000
    },
    failDetach: () => {
      detachFailure = true
    },
    ownerTokenOf: (gateway: RuntimeResources) =>
      (gateway as unknown as { ownerToken: string }).ownerToken,
  }
}

test.each(["global-demo", "eea-demo"] as const)(
  "personal OKX %s enrollment validates credentials, stores only encrypted values and isolates routing",
  async profile => {
    const f = fixture({ profile })
    const { gateway } = await f.start()
    const first = await f.connect(gateway, "first")
    expect(first.status).toBe(200)
    const body = await first.json() as { token: string }
    expect(body.token).toMatch(new RegExp(`^${firstId}\\.[A-Za-z0-9_-]+$`))
    expect(f.validations).toEqual(["api-key-first"])
    expect(f.environments[0]).toMatchObject({
      PERSONAL_ACCOUNT_ID: firstId,
      OKX_PROFILE: profile,
      OKX_API_KEY: "api-key-first",
    })
    expect(f.environments[0].OKX_API_SECRET).toBe("secret-value-first")
    expect(f.environments[0].TELEGRAM_OWNER_USER_ID).toBeUndefined()
    expect(f.opened).toEqual(["owner", firstId])
    const routed = await gateway.handler(request("/v1/state", body.token))
    expect(await routed.json()).toMatchObject({
      account: firstId,
      path: "/v1/state",
    })
    const owner = await gateway.handler(
      request("/v1/state", f.ownerTokenOf(gateway)),
    )
    expect(await owner.json()).toMatchObject({ account: "owner" })
    const replay = await f.connect(gateway, "first")
    expect(replay.status).toBe(200)
    expect((await replay.json() as { token: string }).token).toMatch(
      new RegExp(`^${firstId}\\.`),
    )
    expect(f.validations).toEqual(["api-key-first", "api-key-first"])
  },
)

test("failed credential validation never claims a stored account or leaks provider errors", async () => {
  const f = fixture({ limit: 1 })
  const { gateway } = await f.start()
  await f.connect(gateway, "first")
  const bad = await f.connect(gateway, "first", {
    apiKey: "api-key-first",
    apiSecret: "wrong",
    passphrase: "wrong",
  })
  expect(bad.status).toBe(400)
  const text = await bad.text()
  expect(text).not.toContain("DO NOT LEAK")
  expect(text).not.toContain("wrong")
  // A valid second enrollment is rejected only by the configured capacity.
  const unknown = await f.connect(gateway, "stranger")
  expect(unknown.status).toBe(400)
  expect(((await unknown.json()) as { code: string }).code).toBe(
    "ACCOUNT_LIMIT",
  )
  const owner = await gateway.handler(
    request("/v1/state", f.ownerTokenOf(gateway)),
  )
  expect(await owner.json()).toMatchObject({ account: "owner" })
})

test("setup requires the master key and production HTTPS origins", async () => {
  const noKey = fixture({ noKey: true })
  const { gateway: plain } = await noKey.start()
  const disabled = await noKey.connect(plain, "first")
  expect(disabled.status).toBe(503)
  expect(((await disabled.json()) as { code: string }).code).toBe("SETUP")
  const production = fixture({ production: true })
  const { gateway: secure } = await production.start()
  origin = "http://glasses.example"
  try {
    const insecure = await production.connect(secure, "first")
    expect(insecure.status).toBe(403)
    expect(((await insecure.json()) as { code: string }).code).toBe(
      "PERMISSION",
    )
  } finally {
    origin = "https://glasses.example"
  }
  const trusted = await production.connect(secure, "first")
  expect(trusted.status).toBe(200)
  const proxied = new Request("http://127.0.0.1:3000/v1/connect/okx", {
    method: "POST",
    headers: {
      origin: "https://glasses.example",
      "content-type": "application/json",
    },
    body: JSON.stringify(credentials("second")),
  })
  secure.source.set(proxied, "127.0.0.1")
  const behindTlsProxy = await secure.handler(proxied)
  expect(await behindTlsProxy.json()).not.toMatchObject({ code: "PERMISSION" })
  expect(behindTlsProxy.status).toBe(200)
})

test("gateway routes two personal accounts independently and rejects forged identities", async () => {
  const f = fixture()
  const { gateway } = await f.start()
  const firstToken =
    ((await (await f.connect(gateway, "first")).json()) as { token: string })
      .token
  const secondToken =
    ((await (await f.connect(gateway, "second")).json()) as { token: string })
      .token
  const left = await gateway.handler(request("/v1/state", firstToken))
  const right = await gateway.handler(request("/v1/state", secondToken))
  expect(await left.json()).toMatchObject({ account: firstId })
  expect(await right.json()).toMatchObject({ account: secondId })
  expect(f.opened).toEqual(["owner", firstId, secondId])
  const forged = await gateway.handler(
    request("/v1/state", `${firstId}x.${secondToken.split(".")[1]}`),
  )
  expect(forged.status).toBe(401)
  expect(((await forged.json()) as { code: string }).code).toBe("AUTH_REQUIRED")
  const bare = await gateway.handler(
    request("/v1/state", secondToken.split(".")[1]!),
  )
  expect(bare.status).toBe(401)
})

test("personal Telegram links bind only their verified account chat and detach the direct feed", async () => {
  const f = fixture()
  const { gateway } = await f.start()
  await f.connect(gateway, "first")
  expect(
    await (await gateway.handler(f
      .telegram(101, `/start ${firstId}_${challenge}`, "hook-private", 101)))
      .json(),
  )
    .toMatchObject({ ok: true })
  expect(f.detached).toEqual(["owner:101"])
  const followup = await gateway.handler(
    f.telegram(101, "/status", "hook-private", 101),
  )
  // The followup routes to the linked account; the owner feed was detached before its direct /status.
  expect(f.webhooks.map(webhook => webhook.account)).toEqual([firstId, firstId])
  expect(await followup.json()).toMatchObject({ ok: true })
  const stranger = await gateway.handler(
    f.telegram(202, `/start ${firstId}_${challenge}`, "hook-private", 202),
  )
  expect(stranger.status).toBe(400)
  const mismatch = await gateway.handler(
    f.telegram(101, "/status", "hook-private", 999),
  )
  expect(mismatch.status).toBe(403)
  const replay = await gateway.handler(
    f.telegram(101, `/start ${firstId}_${challenge}`, "hook-private", 101),
  )
  expect(await replay.json()).toMatchObject({ ok: true })
  const wrongSecret = await gateway.handler(
    f.telegram(101, "/status", "hook-wrong"),
  )
  expect(wrongSecret.status).toBe(403)
})

test("a detach failure prevents chat binding and keeps the direct feed working", async () => {
  const f = fixture()
  f.failDetach()
  const { gateway } = await f.start()
  await f.connect(gateway, "first")
  const rejected = await gateway.handler(
    f.telegram(101, `/start ${firstId}_${challenge}`, "hook-private", 101),
  )
  expect(rejected.status).toBe(400)
  const direct = await gateway.handler(
    f.telegram(101, "/status", "hook-private", 101),
  )
  expect(await direct.json()).toMatchObject({ ok: true })
  // The rejected challenge never reaches a provider; the unlinked direct feed receives /status.
  expect(f.webhooks.map(webhook => webhook.account)).toEqual([firstId, "owner"])
})

test("cron ticks owner and a bounded fair batch of personal news with one shared semaphore", async () => {
  const f = fixture()
  const { gateway } = await f.start()
  await f.connect(gateway, "first")
  await f.connect(gateway, "second")
  f.advance()
  const headers = { authorization: "Bearer cron-private" }
  const firstTick = await gateway.handler(
    new Request(`${origin}/internal/news/tick`, { method: "POST", headers }),
  )
  expect(await firstTick.json()).toMatchObject({
    status: "completed",
    searched: 3,
    accepted: 3,
  })
  expect(f.ticks).toEqual(["owner", firstId, secondId])
  const unauthorized = await gateway.handler(
    new Request(`${origin}/internal/news/tick`, {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
    }),
  )
  expect(unauthorized.status).toBe(401)
  expect(f.ticks).toEqual(["owner", firstId, secondId])
  f.advance()
  await gateway.handler(
    new Request(`${origin}/internal/news/tick`, { method: "POST", headers }),
  )
  expect(f.ticks).toEqual([
    "owner",
    firstId,
    secondId,
    "owner",
    firstId,
    secondId,
  ])
})

test("restart resolves stored accounts, rebinds sessions and preserves Telegram routing", async () => {
  const f = fixture()
  const started = await f.start()
  await f.connect(started.gateway, "first")
  await started.gateway.handler(
    f.telegram(101, `/start ${firstId}_${challenge}`, "hook-private", 101),
  )
  await started.stop()
  expect(f.closed).toEqual(expect.arrayContaining(["owner", firstId]))
  const restarted = await f.start()
  const again =
    ((await (await f.connect(restarted.gateway, "first")).json()) as {
      token: string
    })
      .token
  expect(again).toMatch(new RegExp(`^${firstId}\\.`))
  const state = await restarted.gateway.handler(request("/v1/state", again))
  expect(await state.json()).toMatchObject({ account: firstId })
  const status = await restarted.gateway.handler(
    f.telegram(101, "/watch okx BTC-USDT", "hook-private", 101),
  )
  expect(await status.json()).toMatchObject({ ok: true })
  expect(f.webhooks.at(-1)).toMatchObject({ account: firstId })
})

test("websocket authentication selects one tenant without a second identity switch", async () => {
  const f = fixture()
  const { gateway } = await f.start()
  const first =
    ((await (await f.connect(gateway, "first")).json()) as { token: string })
      .token
  const second =
    ((await (await f.connect(gateway, "second")).json()) as { token: string })
      .token
  // The gateway's events adapter performs the token->runtime selection itself;
  // drive it directly through Bun.serve with the gateway's websocket handlers.
  const server = Bun.serve<SocketData>({
    port: 0,
    fetch: (request, bun) => {
      if (new URL(request.url).pathname !== "/v1/events") {
        return new Response("not found", { status: 404 })
      }
      if (bun.upgrade(request, { data: gateway.events.data() })) return
      return new Response("upgrade required", { status: 426 })
    },
    websocket: gateway.events.websocket,
  })
  cleanups.push(() => server.stop(true))
  const frames = (token: string, followup?: string) =>
    new Promise<string[]>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/events`)
      const messages: string[] = []
      socket.onmessage = event => {
        const frame = JSON.parse(event.data as string) as {
          account?: string
          type?: string
        }
        messages.push(frame.account ?? frame.type ?? "unknown")
        // The child adapter replies with exactly one authenticated state frame.
        if (messages.length === (followup ? 2 : 1)) {
          socket.close(1000)
          resolve(messages)
        }
        if (followup && messages.length === 1) socket.send(followup)
      }
      socket.onerror = () => reject(new Error("socket failed"))
      socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token }))
    })
  // The gateway binds one identity per socket: a second auth frame closes it instead of switching.
  const left = await new Promise<string[]>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/events`)
    const messages: string[] = []
    socket.onmessage = event => {
      const frame = JSON.parse(event.data as string) as {
        account?: string
        type?: string
      }
      messages.push(frame.account ?? frame.type ?? "unknown")
      if (messages.length === 1) {
        socket.send(JSON.stringify({ type: "auth", token: second }))
      }
    }
    socket.onerror = () => reject(new Error("socket failed"))
    socket.onclose = () => resolve(messages)
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: "auth", token: first }))
  })
  expect(left).toEqual([firstId])
  const right = await frames(second)
  expect(right).toEqual([secondId])
})

test("registry enforces its configured personal-account capacity", async () => {
  const f = fixture({ limit: 1 })
  const { gateway } = await f.start()
  const first = await f.connect(gateway, "first")
  expect(first.status).toBe(200)
  const second = await f.connect(gateway, "second")
  expect(second.status).toBe(400)
  expect(((await second.json()) as { code: string }).code).toBe("ACCOUNT_LIMIT")
  const reconnect = await f.connect(gateway, "first")
  expect(reconnect.status).toBe(200)
})
