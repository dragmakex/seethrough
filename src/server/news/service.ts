import type { Database } from "bun:sqlite"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { randomBytes } from "node:crypto"
import { InstrumentRef, Text } from "../../../packages/contracts/src/broker"
import {
  NewsAsset,
  NewsInterestProfile,
  NewsInterestUpdate,
  NewsSubscriptionUpdate,
} from "../../../packages/contracts/src/news-profile"
import { NewsItem } from "../../../packages/contracts/src/telegram"
import { encodeJson, parseJson } from "../json"
import type { ModelClient } from "../model"
import { createNewsAdapters, type NewsConfig, type NewsFetch } from "./adapters"
import { createPipeline } from "./pipeline"
import {
  attempt,
  digest,
  NewsError,
  newsFailure,
  secretMatches,
  strictDecode,
  validateAssets,
} from "./policy"
import { createNewsStore, DAY, subscriptionId } from "./store"
export type {
  NewsConfig,
} from "./adapters"
export {
  NewsError,
} from "./policy"
export {
  newsMigrations,
} from "./store"

export interface NewsDependencies {
  db: Database
  config: NewsConfig
  model: ModelClient
  prompt: string
  authorize: (sessionId: string) => Effect.Effect<void, NewsError>
  resolveAssets: (
    refs: readonly InstrumentRef[],
  ) => Effect.Effect<readonly NewsAsset[], NewsError>
  holdings: () => Effect.Effect<
    { assets: readonly NewsAsset[]; verifiedAt: number },
    NewsError
  >
  now?: () => number
  id?: () => string
  fetch?: NewsFetch
}
export interface NewsService {
  handle: (
    sessionId: string,
    path: string,
    method: string,
    body: unknown,
  ) => Effect.Effect<unknown, NewsError>
  inbox: (sessionId: string) => Effect.Effect<NewsItem[], NewsError>
  webhook: (
    headers: Headers,
    body: unknown,
  ) => Effect.Effect<{ ok: true }, NewsError>
  tick: () => Effect.Effect<
    { status: string; searched: number; accepted: number },
    NewsError
  >
  authenticateCron: (token: string) => Effect.Effect<void, NewsError>
  searchNews: (
    request: { query: string; assetIds: readonly InstrumentRef[] },
  ) => Effect.Effect<readonly NewsItem[], NewsError>
  recordResearchEvidence: (
    sessionId: string,
    event: {
      id: string
      topicId: string
      assetIds: readonly string[]
      observedAt: number
    },
  ) => Effect.Effect<void, NewsError>
  readiness: () => Effect.Effect<
    {
      scheduler: boolean
      search: boolean
      sources: boolean
      telegram: boolean
      missing: string[]
      lastFailure: string | null
    },
    NewsError
  >
}
const ReadRequest = Schema.Struct({ deviceId: Text })
const Empty = Schema.Struct({})
const Evidence = Schema.Struct({
  id: Text,
  topicId: Text,
  assetIds: Schema.Array(Text).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
  observedAt: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
})
const asObject = (input: unknown): Record<string, unknown> | null =>
  typeof input === "object" && input !== null && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null
const telegramId = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : null

/** Separate subscription powers only; neither constructor nor model gets policy/submit/cancel. */
export function createNews(deps: NewsDependencies): NewsService {
  const now = deps.now ?? (() => Effect.runSync(Clock.currentTimeMillis)),
    id = deps.id ?? (() => Effect.runSync(Random.nextUUIDv4)),
    config = deps.config
  const store = createNewsStore(deps.db, now),
    adapters = createNewsAdapters(config, deps.fetch ?? fetch, now)
  const pipeline = createPipeline({
    store,
    adapters,
    model: deps.model,
    prompt: deps.prompt,
    now,
    id,
  })
  const readiness = () =>
    attempt(() => {
      const missing: string[] = []
      if (!config.cronToken) missing.push("NEWS_CRON_TOKEN")
      if (!config.braveKey) missing.push("BRAVE_SEARCH_API_KEY")
      if (config.sourceHosts.length === 0) missing.push("NEWS_SOURCE_HOSTS")
      for (
        const [key, value] of [
          [
            "TELEGRAM_BOT_TOKEN",
            config.telegramToken,
          ],
          ["TELEGRAM_WEBHOOK_SECRET", config.telegramWebhookSecret],
          ["TELEGRAM_OWNER_ID", config.telegramOwnerId],
          [
            "TELEGRAM_BOT_USERNAME",
            config.telegramBotUsername,
          ],
        ]
      ) {
        if (!value) {
          missing.push(key!)
        }
      }
      const failure = store.get<{ error_code: string | null }>(
        "SELECT error_code FROM news_jobs WHERE status='failed' ORDER BY bucket DESC LIMIT 1",
      )
      return {
        scheduler: !!config.cronToken,
        search: !!config.braveKey,
        sources: config.sourceHosts.length > 0,
        telegram: ![
          "TELEGRAM_BOT_TOKEN",
          "TELEGRAM_WEBHOOK_SECRET",
          "TELEGRAM_OWNER_ID",
          "TELEGRAM_BOT_USERNAME",
        ]
          .some(x => missing.includes(x)),
        missing,
        lastFailure: failure?.error_code ?? null,
      }
    })
  const updateSubscription = (input: unknown) =>
    Effect.gen(function*() {
      const update = yield* attempt(() =>
        strictDecode(NewsSubscriptionUpdate, input)
      )
      return yield* attempt(() =>
        store.transaction(() => {
          const row = store.subscription()
          if (
            update.enabled && (!row.chat_id || !config
              .telegramToken || !config
              .telegramWebhookSecret || !config
              .telegramOwnerId)
          ) {
            throw newsFailure(
              "NEWS_PAIR_REQUIRED",
              "Pair the configured private SeeThrough News bot before enabling delivery",
            )
          }
          if (
            update.mutedUntil !== null && update.mutedUntil > now() + 30 * DAY
          ) throw newsFailure("NEWS_MUTE_LIMIT", "Mute is limited to 30 days")
          store.run(
            "UPDATE news_subscriptions SET enabled=?,research_consent=?,muted_until=?,quiet_hours=?,consent_version=consent_version+1,version=version+1,updated_at=? WHERE id=?",
            Number(update.enabled),
            Number(update.researchConsent),
            update.mutedUntil,
            update.quietHours === null
              ? null
              : encodeJson(update.quietHours),
            now(),
            subscriptionId,
          )
          if (!update.enabled) store.purgeInferredAndQueued()
          if (!update.researchConsent) {
            store.run(
              "DELETE FROM news_interests WHERE subscription_id=? AND origin='research'",
              subscriptionId,
            )
            store.run(
              "DELETE FROM news_evidence WHERE subscription_id=?",
              subscriptionId,
            )
          }
          return store.view()
        })
      )
    })
  const inbox = (sessionId: string) =>
    deps.authorize(sessionId).pipe(
      Effect.andThen(attempt(() =>
        store
          .readItems()
          .map(item => strictDecode(NewsItem, item))
      )),
    )
  const handle = (
    sessionId: string,
    path: string,
    method: string,
    body: unknown,
  ) =>
    Effect.gen(function*() {
      yield* deps.authorize(sessionId)
      const url = yield* attempt(() => new URL(path, "https://news.invalid"))
      path = url.pathname
      if (path === "/v1/news/reads" && method === "GET") {
        return yield* attempt(() => {
          const deviceId = strictDecode(Text, url.searchParams.get("deviceId"))
          return store
            .all<{ news_id: string; read_at: number }>(
              "SELECT news_id,read_at FROM news_reads WHERE subscription_id=? AND device_id=? ORDER BY read_at DESC LIMIT 100",
              subscriptionId,
              deviceId,
            )
            .map(row => ({ newsId: row.news_id, readAt: row.read_at }))
        })
      }
      if (path === "/v1/news" && method === "GET") {
        return yield* attempt(() =>
          store.readItems().map(item => strictDecode(NewsItem, item))
        )
      }
      if (path === "/v1/news/readiness" && method === "GET") return readiness()
      if (path === "/v1/news/subscription") {
        if (method === "GET") return yield* attempt(() => store.view())
        if (method === "PUT") return yield* updateSubscription(body)
      }
      if (path === "/v1/news/subscription/pair" && method === "POST") {
        yield* attempt(() => strictDecode(Empty, body))
        if (
          !config.telegramOwnerId
          || !config.telegramWebhookSecret
          || !/^[A-Za-z0-9_]{5,32}$/.test(config.telegramBotUsername)
        ) {
          return yield* Effect.fail(
            newsFailure(
              "NEWS_SETUP",
              "Configure Telegram owner ID, webhook secret and bot username before pairing",
            ),
          )
        }
        return yield* attempt(() => {
          store.subscription()
          const code = randomBytes(24).toString("base64url"),
            expiresAt = now() + 300_000
          store.run(
            "UPDATE news_subscriptions SET challenge_hash=?,challenge_expires=? WHERE id=?",
            digest(code),
            expiresAt,
            subscriptionId,
          )
          return {
            code,
            url: `https://t.me/${config.telegramBotUsername}?start=${code}`,
            expiresAt,
          }
        })
      }
      if (path === "/v1/news/interests") {
        if (method === "GET") {
          return yield* attempt(() =>
            strictDecode(NewsInterestProfile, store.profile("settings"))
          )
        }
        if (method === "DELETE") {
          return yield* attempt(() =>
            store.transaction(() => {
              store.subscription()
              store.purgeInferredAndQueued()
              store.run(
                "UPDATE news_subscriptions SET version=version+1,updated_at=? WHERE id=?",
                now(),
                subscriptionId,
              )
              return store.profile("settings")
            })
          )
        }
        if (method === "PUT") {
          const update = yield* attempt(() =>
            strictDecode(NewsInterestUpdate, body)
          )
          const resolved = update.watchlist.length === 0
            ? []
            : yield* deps.resolveAssets(update.watchlist)
          const assets = yield* attempt(() => validateAssets(resolved))
          return yield* attempt(() =>
            store.transaction(() => {
              store.subscription()
              const permitted = new Set([
                ...store
                  .all<{ asset_id: string }>(
                    "SELECT asset_id FROM news_assets WHERE subscription_id=? AND origin='holdings'",
                    subscriptionId,
                  )
                  .map(row => row.asset_id),
                ...assets.map(asset => asset.id),
              ])
              for (const interest of update.interests) {
                if (
                  interest.assetIds.length === 0 || interest
                    .assetIds
                    .some(asset => !permitted.has(asset))
                ) {
                  throw newsFailure(
                    "NEWS_SCOPE",
                    "Explicit interests must reference verified holdings or watchlist assets",
                  )
                }
              }
              store.run(
                "DELETE FROM news_assets WHERE subscription_id=? AND origin='watchlist'",
                subscriptionId,
              )
              for (const asset of assets) {
                store.run(
                  "INSERT INTO news_assets(subscription_id,asset_id,origin,json) VALUES (?,?,'watchlist',?)",
                  subscriptionId,
                  asset.id,
                  encodeJson(asset),
                )
              }
              store.run(
                "DELETE FROM news_interests WHERE subscription_id=? AND origin='explicit'",
                subscriptionId,
              )
              for (const interest of update.interests) {
                store.run(
                  "INSERT INTO news_interests(subscription_id,topic_id,origin,json) VALUES (?,?,'explicit',?)",
                  subscriptionId,
                  interest.topicId,
                  encodeJson({
                    ...interest,
                    origin: "explicit",
                    evidenceIds: [],
                    lastObservedAt: now(),
                    expiresAt: null,
                  }),
                )
              }
              store.run(
                "DELETE FROM news_exclusions WHERE subscription_id=?",
                subscriptionId,
              )
              for (const exclusion of new Set(update.exclusions)) {
                store.run(
                  "INSERT INTO news_exclusions(subscription_id,topic_id) VALUES (?,?)",
                  subscriptionId,
                  exclusion,
                )
              }
              // Preference corrections must not leave old relevance waiting for delivery.
              store.run(
                "DELETE FROM news_deliveries WHERE subscription_id=? AND status='queued'",
                subscriptionId,
              )
              store.run(
                "UPDATE news_subscriptions SET version=version+1,updated_at=? WHERE id=?",
                now(),
                subscriptionId,
              )
              return strictDecode(
                NewsInterestProfile,
                store.profile("settings"),
              )
            })
          )
        }
      }
      const match = /^\/v1\/news\/([^/]+)\/(read|notify|why)$/.exec(path)
      if (match) {
        const newsId = match[1]!, action = match[2]!
        const item = yield* attempt(() => store.item(newsId))
        if (!item) {
          return yield* Effect.fail(
            newsFailure(
              "NEWS_NOT_FOUND",
              "News story is not in this subscription",
            ),
          )
        }
        if (action === "why" && method === "GET") {
          return yield* attempt(() => ({
            reason: item.reason,
            evidenceIds: strictDecode(
              Schema.Array(Text),
              parseJson(item.evidence_ids),
            ),
            correctionOf: item.correction_of,
          }))
        }
        if (action === "read" && method === "POST") {
          return yield* attempt(() => {
            const input = strictDecode(ReadRequest, body)
            store.run(
              "INSERT OR REPLACE INTO news_reads(subscription_id,news_id,device_id,read_at) VALUES (?,?,?,?)",
              subscriptionId,
              newsId,
              input.deviceId,
              now(),
            )
            return { ok: true }
          })
        }
        if (action === "notify" && method === "POST") {
          yield* attempt(() => strictDecode(Empty, body))
          const result = yield* attempt(() => {
            const row = store.subscription()
            if (!row.enabled || !row.chat_id) {
              throw newsFailure(
                "NEWS_CONSENT_REQUIRED",
                "Enable your paired news subscription before sending to phone",
              )
            }
            store.queue(newsId, id())
            return { ok: true }
          })
          yield* pipeline.dispatch().pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError(() =>
              newsFailure(
                "NEWS_DELIVERY_UNKNOWN",
                "Phone delivery may be transmitting; it will not be blindly resent",
              )
            ),
          )
          return result
        }
      }
      return yield* Effect.fail(
        newsFailure("NEWS_ROUTE", "Unsupported news operation"),
      )
    })
  const webhook = (headers: Headers, body: unknown) =>
    Effect.gen(function*() {
      if (
        !secretMatches(
          headers.get("x-telegram-bot-api-secret-token") ?? "",
          config.telegramWebhookSecret,
        )
      ) {
        return yield* Effect.fail(
          newsFailure("NEWS_WEBHOOK_AUTH", "Invalid Telegram webhook secret"),
        )
      }
      const update = asObject(body),
        message = asObject(update?.message),
        callback = asObject(update?.callback_query),
        callbackMessage = asObject(callback?.message)
      const envelope = message ?? callbackMessage,
        sender = asObject(message?.from ?? callback?.from),
        chat = asObject(envelope?.chat)
      const senderId = telegramId(sender?.id), chatId = telegramId(chat?.id)
      if (
        !update
        || typeof update.update_id !== "number"
        || !Number.isSafeInteger(update.update_id)
        || update.update_id < 0
        || senderId !== config.telegramOwnerId
        || chatId !== config.telegramOwnerId
        || chat?.type !== "private"
      ) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_WEBHOOK_OWNER",
            "Only the configured owner's private chat is supported",
          ),
        )
      }
      const fresh = yield* attempt(() => {
        store.subscription()
        return store
          .run(
            "INSERT OR IGNORE INTO news_updates(update_id,received_at) VALUES (?,?)",
            update.update_id as number,
            now(),
          )
          .changes > 0
      })
      if (!fresh) return { ok: true } as const
      const text = typeof message?.text === "string" ? message.text : ""
      const start = /^\/start ([A-Za-z0-9_-]{32})$/.exec(text)
      if (start) {
        yield* attempt(() =>
          store.transaction(() => {
            const row = store.subscription()
            if (
              row.challenge_hash === null
              || row.challenge_expires === null
              || row.challenge_expires <= now()
              || !secretMatches(digest(start[1]!), row.challenge_hash)
            ) {
              throw newsFailure(
                "NEWS_PAIR_INVALID",
                "Pairing challenge is invalid or expired",
              )
            }
            store.run(
              "UPDATE news_subscriptions SET chat_id=?,challenge_hash=NULL,challenge_expires=NULL,version=version+1,updated_at=? WHERE id=?",
              chatId,
              now(),
              subscriptionId,
            )
          })
        )
        return { ok: true } as const
      }
      const row = yield* attempt(() => store.subscription())
      if (row.chat_id !== chatId) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_PAIR_REQUIRED",
            "Pair through the authenticated glasses app first",
          ),
        )
      }
      const current = store.view(row)
      if (text === "/subscribe") {
        yield* updateSubscription({
          enabled: true,
          researchConsent: current.researchConsent,
          mutedUntil: current.mutedUntil,
          quietHours: current.quietHours,
        })
      } else if (text === "/unsubscribe") {
        yield* updateSubscription({
          enabled: false,
          researchConsent: current.researchConsent,
          mutedUntil: current.mutedUntil,
          quietHours: current.quietHours,
        })
      } else if (/^\/mute(?: (\d{1,5}))?$/.test(text)) {
        const minutes = Number(text.split(" ")[1] ?? 60)
        if (minutes < 1 || minutes > 43_200) {
          return yield* Effect.fail(
            newsFailure(
              "NEWS_MUTE_LIMIT",
              "Mute must be between one minute and 30 days",
            ),
          )
        }
        yield* updateSubscription({
          enabled: current.enabled,
          researchConsent: current.researchConsent,
          mutedUntil: now() + minutes * 60_000,
          quietHours: current.quietHours,
        })
      } else if (callback) {
        const data = typeof callback.data === "string" ? callback.data : ""
        if (data.startsWith("read:")) {
          yield* attempt(() => {
            const newsId = data.slice(5)
            if (!store.item(newsId)) {
              throw newsFailure("NEWS_NOT_FOUND", "Unknown story callback")
            }
            store
              .run(
                "INSERT OR REPLACE INTO news_reads(subscription_id,news_id,device_id,read_at) VALUES (?,?,?,?)",
                subscriptionId,
                newsId,
                "telegram",
                now(),
              )
          })
        } else if (data === "mute:60") {
          yield* updateSubscription({
            enabled: current.enabled,
            researchConsent: current.researchConsent,
            mutedUntil: now() + 3_600_000,
            quietHours: current.quietHours,
          })
        } else if (data !== "settings") {
          return yield* Effect.fail(
            newsFailure("NEWS_CALLBACK", "Unsupported news callback"),
          )
        }
        if (typeof callback.id === "string") {
          yield* adapters.answerCallback(
            callback.id,
            data === "settings"
              ? `SeeThrough News: ${
                current.enabled
                  ? "enabled"
                  : "disabled"
              }. Edit interests and quiet hours on your glasses; /unsubscribe stops delivery.`
              : "Saved",
          )
        }
      } else if (text !== "/start") {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_COMMAND",
            "Only /subscribe, /unsubscribe, /mute and news callbacks are supported; no trading or chat replies",
          ),
        )
      }
      return { ok: true } as const
    })
  // One claimed minute-bucket job runs from factory scope; tick keeps a single top-level generator.
  const runNewsJob = (owner: string, bucket: number) =>
    Effect
      .gen(function*() {
        // Failed/stale holdings never expand scope; explicit watchlist remains usable.
        const holdings = yield* deps.holdings().pipe(
          Effect.catch(() => Effect.succeed(null)),
        )
        if (holdings !== null) {
          yield* attempt(() => {
            const assets = validateAssets(holdings.assets)
            if (
              !Number.isSafeInteger(holdings.verifiedAt)
              || holdings.verifiedAt > now()
              || holdings.verifiedAt < 0
            ) {
              throw newsFailure(
                "NEWS_HOLDINGS",
                "Invalid holdings verification time",
              )
            }
            store.transaction(() => {
              store.run(
                "DELETE FROM news_assets WHERE subscription_id=? AND origin='holdings'",
                subscriptionId,
              )
              for (const asset of assets) {
                store.run(
                  "INSERT INTO news_assets(subscription_id,asset_id,origin,json) VALUES (?,?,'holdings',?)",
                  subscriptionId,
                  asset.id,
                  encodeJson(asset),
                )
              }
              store.run(
                "UPDATE news_subscriptions SET holdings_verified_at=? WHERE id=?",
                holdings.verifiedAt,
                subscriptionId,
              )
            })
          })
        }
        const profile = yield* attempt(() =>
          strictDecode(NewsInterestProfile, store.profile("discovery"))
        )
        if (
          profile.assets.length > 0 && (!config.braveKey || config
                .sourceHosts
                .length === 0 || deps.prompt.trim().length === 0)
        ) {
          return yield* Effect.fail(
            newsFailure(
              "NEWS_SETUP",
              "Configure Brave search, allowed source hosts and the separate news prompt",
            ),
          )
        }
        const result = profile.assets.length === 0
          ? { searched: 0, accepted: 0 }
          : yield* pipeline.discover(profile, owner, bucket)
        yield* pipeline.dispatch()
        return {
          status: profile.assets.length === 0 ? "empty" : "completed",
          ...result,
        }
      })
      .pipe(
        Effect.timeout("40 seconds"),
        Effect.mapError(error =>
          Schema.is(NewsError)(error)
            ? error
            : newsFailure(
              "NEWS_DEADLINE",
              "News job exceeded its bounded deadline",
            )
        ),
      )
  const tick = () =>
    Effect.gen(function*() {
      const owner = id(), bucket = Math.floor(now() / 60_000)
      const claim = yield* attempt(() =>
        store.transaction(() => {
          store.recover()
          store.retain()
          const subscription = store.subscription()
          if (!subscription.enabled) return "disabled"
          if (
            store.get<{ bucket: number }>(
              "SELECT bucket FROM news_jobs WHERE status='running' AND expires_at>? LIMIT 1",
              now(),
            )
          ) return "busy"
          return store
              .run(
                "INSERT OR IGNORE INTO news_jobs(bucket,owner,expires_at,status) VALUES (?,?,?,'running')",
                bucket,
                owner,
                now() + 40_000,
              )
              .changes
            ? "claimed"
            : "replayed"
        })
      )
      if (claim !== "claimed") {
        return { status: claim, searched: 0, accepted: 0 }
      }
      const work = runNewsJob(owner, bucket)
      const finalizeJob = Effect.sync(() => {
        store.run(
          "UPDATE news_jobs SET status='completed' WHERE bucket=? AND owner=? AND status='running'",
          bucket,
          owner,
        )
      })
      return yield* work.pipe(
        Effect.tapError(error =>
          attempt(() =>
            store.run(
              "UPDATE news_jobs SET status='failed',error_code=? WHERE bucket=? AND owner=? AND status='running'",
              error.code,
              bucket,
              owner,
            )
          )
        ),
        Effect.ensuring(finalizeJob),
      )
    })
  const searchNews = (
    request: { query: string; assetIds: readonly InstrumentRef[] },
  ) =>
    Effect.gen(function*() {
      const refs = yield* attempt(() =>
        strictDecode(
          Schema.Array(InstrumentRef).check(
            Schema.isMinLength(1),
            Schema.isMaxLength(10),
          ),
          request.assetIds,
        )
      )
      const query = yield* attempt(() =>
        strictDecode(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
          request.query,
        )
      )
      const assets = yield* deps.resolveAssets(refs)
      const safe = yield* attempt(() => validateAssets(assets))
      if (safe.length === 0) return []
      const results = yield* pipeline.cachedSearch(query, safe.map(a => a.id))
      return yield* attempt(() =>
        results.flatMap(source => {
          // On-demand research applies the same content check as scheduled discovery: cited stories must actually mention the asset.
          const matched = safe.filter(a =>
            source.assetIds.includes(a.id)
            && [a.label, ...a.aliases].some(alias =>
              alias.length > 1 && `${source.headline} ${source.excerpt}`
                .toLowerCase()
                .includes(alias.toLowerCase())
            )
          )
          if (matched.length === 0) return []
          return [strictDecode(NewsItem, {
            id: source.id,
            assets: matched.map(a => a.instrument),
            headline: source.headline,
            summary: source.excerpt.slice(0, 600),
            sources: [{
              id: source.id,
              url: source.url,
              publisher: source.publisher,
              publishedAt: source.publishedAt,
              retrievedAt: source.retrievedAt,
            }],
            discoveredAt: source.retrievedAt,
          })]
        })
      )
    })
  const recordResearchEvidence = (
    sessionId: string,
    event: {
      id: string
      topicId: string
      assetIds: readonly string[]
      observedAt: number
    },
  ) =>
    Effect.gen(function*() {
      yield* deps.authorize(sessionId)
      yield* attempt(() => {
        const input = strictDecode(Evidence, event),
          row = store.subscription(),
          profile = store.profile("discovery")
        if (!/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,127}$/.test(input.topicId)) {
          throw newsFailure(
            "NEWS_TOPIC_ID",
            "Research evidence accepts canonical topic IDs, never raw transcripts",
          )
        }
        if (!row.enabled || !row.research_consent) {
          throw newsFailure(
            "NEWS_RESEARCH_CONSENT",
            "Research personalization requires separate active consent",
          )
        }
        if (
          input.observedAt > now()
          || input.observedAt < now() - 30 * DAY
          || input
            .assetIds
            .some(asset => !profile.assets.some(a => a.id === asset))
          || profile.exclusions.includes(input.topicId)
        ) {
          throw newsFailure(
            "NEWS_EVIDENCE_SCOPE",
            "Research evidence exceeded consented asset scope",
          )
        }
        const count = store
          .get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM news_evidence WHERE subscription_id=? AND expires_at>?",
            subscriptionId,
            now(),
          )!
          .n
        if (count >= 100) {
          throw newsFailure(
            "NEWS_EVIDENCE_LIMIT",
            "Research personalization evidence limit reached",
          )
        }
        store.run(
          "INSERT OR IGNORE INTO news_evidence(id,subscription_id,topic_id,asset_ids,observed_at,expires_at) VALUES (?,?,?,?,?,?)",
          input.id,
          subscriptionId,
          input.topicId,
          encodeJson(input.assetIds),
          input.observedAt,
          input.observedAt + 30 * DAY,
        )
      })
    })
  const authenticateCron = (token: string) =>
    secretMatches(token, config.cronToken)
      ? Effect.void
      : Effect.fail(
        newsFailure("NEWS_CRON_AUTH", "Invalid private news scheduler token"),
      )
  return {
    handle,
    inbox,
    webhook,
    tick,
    authenticateCron,
    searchNews,
    recordResearchEvidence,
    readiness,
  }
}
