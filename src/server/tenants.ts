/** @effect-diagnostics nodeBuiltinImport:skip-file */
/** @effect-diagnostics asyncFunction:skip-file */
/** @effect-diagnostics globalTimers:skip-file */
/** @effect-diagnostics globalTimersInEffect:skip-file */
// HTTP/WS adapters are the only Promise runners; the directory and child lifetimes stay Effect-scoped.
import type { ServerWebSocket } from "bun"
import { Database } from "bun:sqlite"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto"
import { chmodSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import {
  createAdapter,
  type OkxConfig,
} from "../../packages/connectors/okx/src/index"
import { PlatformError } from "../../packages/contracts/src/errors"
import { OkxConnectionRequest } from "../../packages/contracts/src/platform"
import { secretMatches } from "./auth"
import type { EventsAdapter, SocketData } from "./events"
import { decode } from "./http"
import { encodeJson, parseJson } from "./json"
import { newsEntryDeadlineMs } from "./news/service"
import type { RuntimeResources } from "./runtime"

// One cron invocation; the scheduler's request timeout must exceed it.
const newsInvocationMs = 55_000

type Environment = Readonly<Record<string, string | undefined>>
type Credentials = typeof OkxConnectionRequest.Type
type ChildFactory = (
  env: Environment,
) => Effect.Effect<RuntimeResources, PlatformError, Scope.Scope>
export interface PersonalAccountDependencies {
  readonly validate?: (
    credentials: Credentials,
  ) => Effect.Effect<string, PlatformError>
  readonly now?: () => number
  readonly tenantId?: () => string
}
interface AccountRow {
  id: string
  lookup: string
  account_id: string
  credentials: string
}
interface Child {
  readonly scope: Scope.Closeable
  readonly ready: Deferred.Deferred<RuntimeResources, PlatformError>
  readonly enrollment: Semaphore.Semaphore
  runtime?: RuntimeResources
}
const failure = (code: string, message: string) =>
  new PlatformError({ code, message })
const attempt = <A>(body: () => A) =>
  Effect.try({
    try: body,
    catch: () =>
      failure("STORAGE", "Personal account directory is unavailable"),
  })
const newsFailure = (error: { code: string; message: string }) =>
  failure(error.code, error.message)
const validateDemoCredentials = (
  profile: OkxConfig["profile"],
  credentials: Credentials,
) =>
  Effect.scoped(
    Effect
      .gen(function*() {
        // A fresh connector must prove the submitted secret, never a previously connected tenant's credentials.
        const broker = createAdapter({
          profile,
          apiKey: credentials.apiKey,
          secretKey: credentials.apiSecret,
          passphrase: credentials.passphrase,
        })
        yield* Effect.acquireRelease(
          Effect.succeed(broker),
          value => value.disconnect().pipe(Effect.catch(() => Effect.void)),
        )
        yield* broker.connect()
        const account = yield* broker.account()
        if (
          account.venue !== "okx" || account.environment !== "demo" || !account
            .accountId
        ) {
          return yield* failure(
            "CONNECTION_REJECTED",
            "A verified OKX demo account in the configured region is required",
          )
        }
        return account.accountId
      })
      .pipe(
        Effect.timeout("20 seconds"),
        Effect.mapError(() =>
          failure(
            "CONNECTION_REJECTED",
            "Submitted OKX demo credentials could not be verified in the configured region",
          )
        ),
      ),
  )

const response = (value: unknown, status = 200) =>
  new Response(encodeJson(value), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })
const readBody = (request: Request, maximum: number) =>
  Effect
    .tryPromise({
      try: async signal => {
        if (!request.body) throw new Error("Missing JSON body")
        const reader = request.body.getReader(), chunks: Uint8Array[] = []
        let size = 0
        const abort = () => {
          void reader.cancel().catch(() => {})
        }
        signal.addEventListener("abort", abort, { once: true })
        try {
          while (true) {
            if (signal.aborted) throw new Error("Interrupted")
            const next = await reader.read()
            if (next.done) break
            size += next.value.byteLength
            if (size > maximum) throw new Error("Oversized body")
            chunks.push(next.value)
          }
          const bytes = new Uint8Array(size)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          return parseJson(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          ) as unknown
        } finally {
          signal.removeEventListener("abort", abort)
          await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      },
      catch: () => failure("REJECTED", "Invalid or oversized JSON body"),
    })
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.mapError(() =>
        failure("REJECTED", "Invalid, oversized or timed-out JSON body")
      ),
    )

/** A directory selects an account only from an authenticated token or verified Telegram binding. */
export const attachPersonalAccounts = (
  core: RuntimeResources,
  env: Environment,
  childFactory: ChildFactory,
  dependencies: PersonalAccountDependencies = {},
): Effect.Effect<RuntimeResources, PlatformError, Scope.Scope> =>
  Effect.gen(function*() {
    const scope = yield* Scope.Scope
    const now = dependencies.now ?? Date.now
    const profile = env.OKX_PROFILE || "global-demo"
    if (profile !== "global-demo" && profile !== "eea-demo") {
      return yield* failure(
        "SETUP",
        "Select the reviewed global-demo or eea-demo OKX profile",
      )
    }
    const validate = dependencies.validate
      ?? ((credentials: Credentials) =>
        validateDemoCredentials(profile, credentials))
    const keyText = env.PERSONAL_ACCOUNTS_KEY ?? ""
    const configured = /^[a-fA-F0-9]{64}$/.test(keyText)
    const configuredLimit = Number(env.PERSONAL_ACCOUNTS_LIMIT ?? 100)
    if (
      !Number.isSafeInteger(configuredLimit)
      || configuredLimit < 1
      || configuredLimit > 1000
    ) {
      return yield* failure(
        "SETUP",
        "PERSONAL_ACCOUNTS_LIMIT must be an integer from 1 to 1000",
      )
    }
    const key = configured ? Buffer.from(keyText, "hex") : null
    const directory = env.DATA_DIR || "./data"
    const db = configured
      ? yield* Effect.acquireRelease(
        attempt(() => {
          mkdirSync(directory, { recursive: true, mode: 0o700 })
          const path = join(directory, "personal-accounts.sqlite")
          const database = new Database(path, { strict: true, create: true })
          try {
            chmodSync(path, 0o600)
            database.exec(
              `PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,lookup TEXT UNIQUE NOT NULL,account_id TEXT UNIQUE NOT NULL,credentials TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS telegram_bindings(chat_id TEXT PRIMARY KEY,tenant_id TEXT UNIQUE NOT NULL REFERENCES accounts(id));
        CREATE TABLE IF NOT EXISTS enrollment_rates(source TEXT NOT NULL,bucket INTEGER NOT NULL,attempts INTEGER NOT NULL,PRIMARY KEY(source,bucket));
        CREATE TABLE IF NOT EXISTS news_attempts(id TEXT PRIMARY KEY,last_attempt INTEGER NOT NULL);
        INSERT OR IGNORE INTO news_attempts(id,last_attempt) VALUES('',0);`,
            )
            const count = database
              .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM accounts")
              .get()!
              .n
            if (count > configuredLimit) {
              throw new Error("Configured cap below registry size")
            }
            return database
          } catch (error) {
            database.close()
            throw error
          }
        }),
        database => Effect.sync(() => database.close()),
      )
      : null
    const children = new Map<string, Child>()
    const creationLock = Semaphore.makeUnsafe(1),
      enrollmentLock = Semaphore.makeUnsafe(1),
      telegramLock = Semaphore.makeUnsafe(1)
    let stopped = false
    const sockets = new Map<
      ServerWebSocket<SocketData>,
      {
        adapter: EventsAdapter | null
        selecting: boolean
        timer: Timer
        controller: AbortController
      }
    >()
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopped = true
        for (const [socket, state] of sockets) {
          clearTimeout(state.timer)
          state.controller.abort()
          socket.close(1001, "Server stopping")
        }
        sockets.clear()
        key?.fill(0)
      })
    )
    const lookup = (apiKey: string) =>
      createHmac("sha256", key!).update("okx-api-key\0").update(apiKey).digest(
        "hex",
      )
    const encrypt = (id: string, credentials: Credentials) => {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key!, iv)
      cipher.setAAD(Buffer.from(id))
      const ciphertext = Buffer.concat([
        cipher.update(encodeJson(credentials), "utf8"),
        cipher.final(),
      ])
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
        "base64url",
      )
    }
    const decrypt = (row: AccountRow): Credentials => {
      const bytes = Buffer.from(row.credentials, "base64url")
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key!,
        bytes.subarray(0, 12),
      )
      decipher.setAAD(Buffer.from(row.id))
      decipher.setAuthTag(bytes.subarray(12, 28))
      const plaintext = Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ])
      try {
        return Schema.decodeUnknownSync(OkxConnectionRequest)(
          parseJson(plaintext.toString("utf8")),
          { onExcessProperty: "error" },
        )
      } finally {
        plaintext.fill(0)
      }
    }
    const getRuntime = (
      id: string,
    ): Effect.Effect<RuntimeResources, PlatformError> =>
      Effect.gen(function*() {
        const child = yield* Effect
          .gen(function*() {
            if (stopped || !db || !key) {
              return yield* failure(
                "AUTH_REQUIRED",
                "Personal account is unavailable",
              )
            }
            const existing = children.get(id)
            if (existing) return existing
            const row = yield* attempt(() =>
              db
                .query<AccountRow, [string]>(
                  "SELECT * FROM accounts WHERE id=?",
                )
                .get(id)
            )
            if (!row) {
              return yield* failure("AUTH_REQUIRED", "Unknown personal account")
            }
            const credentials = yield* attempt(() => decrypt(row))
            const childEnv: Record<string, string | undefined> = { ...env }
            for (const name of Object.keys(childEnv)) {
              if (
                name.startsWith("OKX_")
                || name.startsWith("PERSONAL_ACCOUNTS_")
                || name === "TELEGRAM_OWNER_USER_ID"
              ) delete childEnv[name]
            }
            childEnv.PERSONAL_ACCOUNT_ID = id
            childEnv.DATA_DIR = join(directory, "users", id)
            childEnv.OKX_PROFILE = profile
            childEnv.OKX_API_KEY = credentials.apiKey
            childEnv.OKX_API_SECRET = credentials.apiSecret
            childEnv.OKX_API_PASSPHRASE = credentials.passphrase
            yield* attempt(() => {
              mkdirSync(join(directory, "users"), {
                recursive: true,
                mode: 0o700,
              })
              mkdirSync(childEnv.DATA_DIR!, { recursive: true, mode: 0o700 })
              chmodSync(childEnv.DATA_DIR!, 0o700)
            })
            const childScope = yield* Scope.fork(scope)
            const child: Child = {
              scope: childScope,
              ready: yield* Deferred.make<RuntimeResources, PlatformError>(),
              enrollment: Semaphore.makeUnsafe(1),
            }
            children.set(id, child)
            const start = Effect.gen(function*() {
              const result = yield* Effect.exit(
                childFactory(childEnv).pipe(
                  Scope.provide(childScope),
                  Effect.timeout("25 seconds"),
                  Effect.mapError(() =>
                    failure(
                      "CONNECTION_UNAVAILABLE",
                      "Personal account services are temporarily unavailable",
                    )
                  ),
                ),
              )
              if (Exit.isFailure(result)) {
                yield* Scope.close(childScope, result)
                children.delete(id)
              } else child.runtime = result.value
              yield* Deferred.done(child.ready, result)
            })
            yield* Effect.forkIn(start, scope)
            return child
          })
          .pipe(Semaphore.withPermit(creationLock))
        return yield* Deferred.await(child.ready)
      })
    const enroll = (request: Request) =>
      Effect
        .gen(function*() {
          if (!db || !key) {
            return yield* failure(
              "SETUP",
              "Personal OKX setup requires PERSONAL_ACCOUNTS_KEY (64 hexadecimal characters) on the server",
            )
          }
          const origin = request.headers.get("origin")
          if (!origin || !core.origins.has(origin)) {
            return yield* failure(
              "PERMISSION",
              "An exact allowed setup origin is required",
            )
          }
          if (
            env.NODE_ENV === "production"
            && (!env.PUBLIC_ORIGIN
              || new URL(env.PUBLIC_ORIGIN).protocol !== "https:"
              || new URL(origin).protocol !== "https:")
          ) {
            return yield* failure(
              "PERMISSION",
              "Personal account setup requires HTTPS",
            )
          }
          const allowed = yield* attempt(() =>
            db.transaction(() => {
              const bucket = Math.floor(now() / 600_000)
              db.query("DELETE FROM enrollment_rates WHERE bucket<?").run(
                bucket - 1,
              )
              const source = createHmac("sha256", key)
                .update("enrollment-source\0")
                .update(core.source.get(request) ?? "unknown")
                .digest("hex")
              for (
                const [name, limit] of [["global", 30], [source, 5]] as const
              ) {
                const prior = db
                  .query<{ attempts: number }, [string, number]>(
                    "SELECT attempts FROM enrollment_rates WHERE source=? AND bucket=?",
                  )
                  .get(name, bucket)
                if ((prior?.attempts ?? 0) >= limit) return false
              }
              for (const name of ["global", source]) {
                db
                  .query(
                    "INSERT INTO enrollment_rates(source,bucket,attempts) VALUES(?,?,1) ON CONFLICT(source,bucket) DO UPDATE SET attempts=attempts+1",
                  )
                  .run(name, bucket)
              }
              return true
            })()
          )
          if (!allowed) {
            return yield* failure(
              "RATE_LIMIT",
              "Personal account setup attempt limit reached",
            )
          }
          const credentials = yield* decode(
            OkxConnectionRequest,
            yield* readBody(request, 4096),
          )
          const accountId = yield* validate(credentials).pipe(
            Effect.timeout("20 seconds"),
            Effect.mapError(() =>
              failure(
                "CONNECTION_REJECTED",
                "Submitted OKX demo credentials could not be verified in the configured region",
              )
            ),
          )
          if (!accountId || accountId.length > 256) {
            return yield* failure(
              "CONNECTION_REJECTED",
              "A verified OKX demo account in the configured region is required",
            )
          }
          return yield* Effect
            .gen(function*() {
              const hash = lookup(credentials.apiKey)
              let row = yield* attempt(() =>
                db
                  .query<AccountRow, [string]>(
                    "SELECT * FROM accounts WHERE lookup=?",
                  )
                  .get(hash)
              )
              if (row && row.account_id !== accountId) {
                return yield* failure(
                  "CONNECTION_REJECTED",
                  "Submitted credentials do not match the registered account",
                )
              }
              if (!row) {
                const count = yield* attempt(() =>
                  db
                    .query<{ n: number }, []>(
                      "SELECT COUNT(*) AS n FROM accounts",
                    )
                    .get()!
                    .n
                )
                if (count >= configuredLimit) {
                  return yield* failure(
                    "ACCOUNT_LIMIT",
                    "Personal account capacity has been reached",
                  )
                }
                const duplicate = yield* attempt(() =>
                  db
                    .query<{ id: string }, [string]>(
                      "SELECT id FROM accounts WHERE account_id=?",
                    )
                    .get(accountId)
                )
                if (duplicate) {
                  return yield* failure(
                    "CONNECTION_REJECTED",
                    "Reconnect this account with its original API credentials",
                  )
                }
                const id = dependencies.tenantId?.()
                  ?? randomBytes(16).toString("base64url")
                if (!/^[A-Za-z0-9_-]{22}$/.test(id)) {
                  return yield* failure(
                    "SETUP",
                    "Invalid personal account identifier",
                  )
                }
                row = {
                  id,
                  lookup: hash,
                  account_id: accountId,
                  credentials: encrypt(id, credentials),
                }
                yield* attempt(() =>
                  db.transaction(() => {
                    db
                      .query(
                        "INSERT INTO accounts(id,lookup,account_id,credentials) VALUES(?,?,?,?)",
                      )
                      .run(row!.id, hash, accountId, row!.credentials)
                    db
                      .query(
                        "INSERT INTO news_attempts(id,last_attempt) VALUES(?,0)",
                      )
                      .run(row!.id)
                  })()
                )
              } else {
                const previous = yield* attempt(() => decrypt(row!))
                if (
                  previous.apiSecret !== credentials.apiSecret
                  || previous.passphrase !== credentials.passphrase
                ) {
                  const child = children.get(row.id)
                  if (child) {
                    yield* Scope.close(child.scope, Exit.void)
                    children.delete(row.id)
                  }
                  yield* attempt(() =>
                    db
                      .query("UPDATE accounts SET credentials=? WHERE id=?")
                      .run(encrypt(row!.id, credentials), row!.id)
                  )
                }
              }
              const runtime = yield* getRuntime(row.id)
              const session = yield* Effect
                .gen(function*() {
                  const challenge = yield* runtime
                    .auth
                    .issuePairing()
                  return yield* runtime.auth.pair(
                    challenge.code,
                    "personal-account-setup",
                  )
                })
                .pipe(Semaphore.withPermit(children.get(row.id)!.enrollment))
              const token = `${row.id}.${session.token}`
              if (token.length > 128) {
                return yield* failure(
                  "SETUP",
                  "Personal session token exceeds the client protocol bound",
                )
              }
              return response({ token })
            })
            .pipe(Semaphore.withPermit(enrollmentLock))
        })
        .pipe(
          Effect.timeout("45 seconds"),
          Effect.mapError(error =>
            Schema.is(PlatformError)(error)
              ? error
              : failure(
                "CONNECTION_UNAVAILABLE",
                "Personal account setup timed out",
              )
          ),
        )

    const selectToken = (token: string) =>
      Effect.gen(function*() {
        if (token.length > 128 || !token) {
          return yield* failure("AUTH_REQUIRED", "Invalid session token")
        }
        if (
          !token.includes(".")
        ) return { runtime: core, token }
        const parsed = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{32,105})$/.exec(
          token,
        )
        if (!parsed) {
          return yield* failure(
            "AUTH_REQUIRED",
            "Invalid personal session token",
          )
        }
        return { runtime: yield* getRuntime(parsed[1]!), token: parsed[2]! }
      })
    const webhook = (request: Request) =>
      Effect.gen(function*() {
        if (
          !env.TELEGRAM_WEBHOOK_SECRET?.trim() || !secretMatches(
            request
              .headers
              .get("x-telegram-bot-api-secret-token") ?? "",
            env.TELEGRAM_WEBHOOK_SECRET,
          )
        ) {
          return yield* failure(
            "NEWS_WEBHOOK_AUTH",
            "Invalid Telegram webhook secret",
          )
        }
        const body = yield* readBody(request, 65_536)
        const object = (value: unknown): Record<string, unknown> | null =>
          typeof value === "object" && value !== null && !Array.isArray(value)
            ? value as Record<string, unknown>
            : null
        const update = object(body),
          message = object(update?.message),
          callback = object(update?.callback_query)
        const envelope = message ?? object(callback?.message),
          sender = object(message?.from ?? callback?.from),
          chat = object(envelope?.chat)
        if (
          !update
          || typeof update.update_id !== "number"
          || !Number.isSafeInteger(update.update_id)
          || update.update_id < 0
          || sender?.is_bot !== false
          || typeof sender.id !== "number"
          || !Number.isSafeInteger(sender.id)
          || sender.id <= 0
          || chat?.id !== sender.id
          || chat.type !== "private"
          || (message !== null && callback !== null)
        ) {
          return yield* failure(
            "NEWS_WEBHOOK_OWNER",
            "A verified sender's own private chat is required",
          )
        }
        const chatId = String(sender.id)
        return yield* Effect
          .gen(function*() {
            const binding = db
              ? yield* attempt(() =>
                db
                  .query<{ tenant_id: string }, [string]>(
                    "SELECT tenant_id FROM telegram_bindings WHERE chat_id=?",
                  )
                  .get(chatId)
              )
              : null
            const challenge = typeof message?.text === "string"
              ? /^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{22})_([A-Za-z0-9_-]{32})$/
                .exec(message.text.trim())
              : null
            if (challenge && binding && binding.tenant_id !== challenge[1]) {
              return yield* failure(
                "NEWS_PAIRING_CONFLICT",
                "This Telegram chat is already linked to another personal account",
              )
            }
            const id = challenge?.[1] ?? binding?.tenant_id
            if (!id) {
              return response(
                yield* core.news.webhook(request.headers, body).pipe(Effect
                  .mapError(newsFailure)),
              )
            }
            const other = db
              ? yield* attempt(() =>
                db
                  .query<{ chat_id: string }, [string]>(
                    "SELECT chat_id FROM telegram_bindings WHERE tenant_id=?",
                  )
                  .get(id)
              )
              : null
            if (other && other.chat_id !== chatId) {
              return yield* failure(
                "NEWS_PAIRING_CONFLICT",
                "This personal account already has a linked Telegram chat",
              )
            }
            const runtime = yield* getRuntime(id)
            const result = yield* runtime
              .news
              .webhook(request.headers, body)
              .pipe(Effect.mapError(newsFailure))
            const linked = yield* runtime.news.linkedChatId().pipe(
              Effect.mapError(newsFailure),
            )
            if (linked !== chatId) {
              return yield* failure(
                "NEWS_PAIRING_REQUIRED",
                "A valid personal Telegram pairing challenge is required",
              )
            }
            if (!binding) {
              // No provider tick can interleave the detach/bind sequence: cron uses this same semaphore.
              const committed = yield* Effect.exit(Effect.gen(function*() {
                yield* core.news.detachTelegram(chatId).pipe(
                  Effect.mapError(newsFailure),
                )
                yield* attempt(() =>
                  db!
                    .query(
                      "INSERT INTO telegram_bindings(chat_id,tenant_id) VALUES(?,?)",
                    )
                    .run(chatId, id)
                )
              }))
              if (Exit.isFailure(committed)) {
                yield* runtime
                  .news
                  .detachTelegram(chatId)
                  .pipe(Effect.mapError(newsFailure))
                return yield* committed
              }
            }
            return response(result)
          })
          .pipe(Semaphore.withPermit(telegramLock))
      })
    const cron = (request: Request) =>
      Effect
        .gen(function*() {
          // Authenticate before registry reads, child startup, fairness updates, or provider calls.
          yield* core
            .news
            .authenticateCron(
              (request.headers.get("authorization") ?? "").replace(
                /^Bearer /,
                "",
              ),
            )
            .pipe(Effect.mapError(newsFailure))
          return yield* Effect
            .gen(function*() {
              if (!db) {
                return response(
                  yield* core.news.tick().pipe(Effect.mapError(newsFailure)),
                )
              }
              const selected = yield* attempt(() =>
                db
                  .query<{ id: string }, []>(
                    "SELECT id FROM news_attempts ORDER BY last_attempt,id LIMIT 3",
                  )
                  .all()
              )
              const results: {
                status: string
                searched: number
                accepted: number
              }[] = []
              const started = now()
              for (const entry of selected) {
                // An entry that cannot finish inside this invocation waits for the next minute instead of being interrupted mid-delivery.
                if (now() - started > newsInvocationMs - newsEntryDeadlineMs) {
                  break
                }
                yield* attempt(() =>
                  db
                    .query(
                      "UPDATE news_attempts SET last_attempt=MAX(?,(SELECT MAX(last_attempt)+1 FROM news_attempts)) WHERE id=?",
                    )
                    .run(now(), entry.id)
                )
                const result = yield* Effect
                  .gen(function*() {
                    const runtime = entry.id === ""
                      ? core
                      : yield* getRuntime(entry.id)
                    return yield* runtime.news.tick().pipe(
                      Effect.mapError(newsFailure),
                    )
                  })
                  .pipe(
                    Effect.timeout(`${newsEntryDeadlineMs} millis`),
                    Effect.catch(() =>
                      Effect.succeed({
                        status: "failed",
                        searched: 0,
                        accepted: 0,
                      })
                    ),
                  )
                results.push(result)
              }
              return response({
                status: results.some(result => result.status === "completed")
                  ? "completed"
                  : results.some(result => result.status === "failed")
                  ? "partial"
                  : "idle",
                searched: results.reduce(
                  (sum, result) => sum + result.searched,
                  0,
                ),
                accepted: results.reduce(
                  (sum, result) => sum + result.accepted,
                  0,
                ),
              })
            })
            .pipe(Semaphore.withPermit(telegramLock))
        })
        .pipe(
          Effect.timeout(`${newsInvocationMs} millis`),
          Effect.mapError(error =>
            Schema.is(PlatformError)(error)
              ? error
              : failure(
                "NEWS_TIMEOUT",
                "News invocation reached its bounded deadline",
              )
          ),
        )
    const dispatch = (request: Request) =>
      Effect
        .gen(function*() {
          // The web handler dispatches the raw Request via `.source`; enrollment reads
          // the caller's recorded source from that exact object.
          // The Effect web handler dispatches the raw Request via the wrapped request's
          // `.source` property; fall back to the request itself in direct test calls.
          const caller = (request as unknown as { source?: Request }).source
            ?? request
          if (stopped) {
            return yield* failure("UNAVAILABLE", "Server is stopping")
          }
          const origin = request.headers.get("origin"),
            url = new URL(request.url)
          if (origin && !core.origins.has(origin)) {
            return yield* failure("PERMISSION", "Origin not allowed")
          }
          if (
            request.method === "OPTIONS"
          ) {
            return new Response(null, { status: 204 })
          }
          if (url.pathname === "/v1/connect/okx") {
            if (request.method !== "POST") {
              return response(
                { code: "NOT_FOUND", message: "Route not found" },
                404,
              )
            }
            return yield* enroll(caller)
          }
          if (
            url.pathname === "/internal/news/tick" && request.method === "POST"
          ) return yield* cron(caller)
          if (
            url.pathname === "/v1/telegram/webhook" && request.method === "POST"
          ) return yield* webhook(caller)
          // A six-digit owner challenge never selects a tenant, even with a prefixed Authorization header.
          if (url.pathname === "/v1/pair") {
            return yield* Effect.promise(() => core.handler(request))
          }
          const authorization = request.headers.get("authorization")
          if (
            !authorization?.startsWith("Bearer ")
            || !authorization.includes(".")
          ) return yield* Effect.promise(() => core.handler(request))
          const selected = yield* selectToken(authorization.slice(7))
          const headers = new Headers(request.headers)
          headers.set("authorization", `Bearer ${selected.token}`)
          const forwarded = new Request(request, { headers })
          // `new Request(request)` loses the WeakMap identity; map the caller's recorded
          // source onto the forwarded object for both directories.
          const callerSource = core.source.get(caller) ?? "unknown"
          core.source.set(forwarded, callerSource)
          selected.runtime.source.set(forwarded, callerSource)
          const result = yield* Effect.promise(() =>
            selected.runtime.handler(forwarded)
          )
          // The web handler may return undefined for intercepted upgrades; never forward that.
          return result ?? new Response(null, { status: 204 })
        })
        .pipe(Effect.catch(error =>
          Effect.succeed(
            response(
              {
                code: error.code,
                message: error.message,
              },
              error.code === "AUTH_REQUIRED" || error.code === "NEWS_CRON_AUTH"
                ? 401
                : error.code === "PERMISSION"
                    || error.code === "NEWS_WEBHOOK_AUTH"
                    || error.code === "NEWS_WEBHOOK_OWNER"
                ? 403
                : error.code === "RATE_LIMIT"
                ? 429
                : error.code === "SETUP" || error.code === "UNAVAILABLE"
                ? 503
                : 400,
            ),
          )
        ))
    const handler = async (request: Request) => {
      const result = await Effect.runPromise(dispatch(request), {
        signal: request.signal,
      })
      const headers = new Headers(result?.headers ?? new Headers()),
        origin = request.headers.get("origin")
      if (origin && core.origins.has(origin)) {
        headers.set("access-control-allow-origin", origin)
        headers.set("vary", "Origin")
        headers.set(
          "access-control-allow-methods",
          "GET,POST,PUT,DELETE,OPTIONS",
        )
        headers.set(
          "access-control-allow-headers",
          "authorization,content-type,idempotency-key",
        )
      }
      return new Response(result?.body ?? null, {
        status: result?.status ?? 204,
        headers,
      })
    }
    const events: EventsAdapter = {
      data: core.events.data,
      websocket: {
        ...core.events.websocket,
        open: ws => {
          if (stopped) {
            ws.close(1001, "Server stopping")
            return
          }
          const controller = new AbortController()
          const timer = setTimeout(() => {
            controller.abort()
            ws.close(1008, "Authentication timeout")
          }, 5000)
          sockets.set(ws, {
            adapter: null,
            selecting: false,
            timer,
            controller,
          })
        },
        message: (ws, value) => {
          const state = sockets.get(ws)
          if (!state || ws.data.closed) return
          if (state.selecting) {
            state.controller.abort()
            ws.close(1008, "Wait for authentication")
            return
          }
          if (state.adapter) {
            if (typeof value === "string") {
              try {
                const control = parseJson(value) as { type?: string }
                if (control?.type === "auth") {
                  ws.close(1008, "Socket already authenticated")
                  return
                }
              } catch { /* The selected adapter reports malformed controls. */ }
            }
            state.adapter.websocket.message(ws, value)
            return
          }
          state.selecting = true
          if (typeof value !== "string" || Buffer.byteLength(value) > 1024) {
            state.controller.abort()
            ws.close(1008, "Authenticate before audio")
            return
          }
          const authenticate = Effect
            .gen(function*() {
              const control = yield* decode(
                Schema.Struct({
                  type: Schema.Literal("auth"),
                  token: Schema.String.check(Schema
                    .isMaxLength(128)),
                }),
                yield* Effect.try({
                  try: () => parseJson(value),
                  catch: () =>
                    failure("AUTH_REQUIRED", "Invalid authentication frame"),
                }),
              )
              const selected = yield* selectToken(control.token)
              yield* selected.runtime.auth.authenticate(selected.token)
              if (state.controller.signal.aborted || ws.data.closed) return
              clearTimeout(state.timer)
              state.adapter = selected.runtime.events
              ws.data = selected.runtime.events.data()
              state.adapter.websocket.open?.(ws)
              state.adapter.websocket.message(
                ws,
                encodeJson({
                  type: "auth",
                  token: selected.token,
                }),
              )
            })
            .pipe(
              Effect.timeout("5 seconds"),
              Effect.catch(() =>
                Effect.sync(() => {
                  ws.close(1008, "Invalid session authentication")
                })
              ),
            )
          void Effect
            .runPromise(authenticate, { signal: state.controller.signal })
            .catch(() => {
              ws.close(1008, "Authentication interrupted")
            })
            .finally(() => {
              state.selecting = false
            })
        },
        close: (ws, code, reason) => {
          const state = sockets.get(ws)
          if (!state) return
          clearTimeout(state.timer)
          state.controller.abort()
          state.adapter?.websocket.close?.(ws, code, reason)
          ws.data.closed = true
          sockets.delete(ws)
        },
        drain: ws => {
          sockets.get(ws)?.adapter?.websocket.drain?.(ws)
        },
      },
      refresh: async () => {
        await core.events.refresh()
        for (const child of children.values()) {
          if (child.runtime) {
            await child
              .runtime
              .events
              .refresh()
          }
        }
      },
      close: () => {
        for (const [ws, state] of sockets) {
          clearTimeout(state.timer)
          state.controller.abort()
          ws.close(1001, "Server stopping")
        }
        core.events.close()
        for (const child of children.values()) child.runtime?.events.close()
      },
    }
    return {
      ...core,
      handler,
      events,
      tick: () =>
        Effect.gen(function*() {
          yield* core.tick()
          for (const child of children.values()) {
            if (child.runtime) {
              yield* child
                .runtime
                .tick()
                .pipe(Effect.catch(() => Effect.void))
            }
          }
        }),
    }
  })
