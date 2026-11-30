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
  NewsVoiceAction,
} from "../../../packages/contracts/src/news-profile"
import { AssistantResponse } from "../../../packages/contracts/src/platform"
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
import {
  createNewsStore,
  DAY,
  subscriptionId as legacySubscriptionId,
} from "./store"
export type {
  NewsConfig,
} from "./adapters"
export {
  NewsError,
} from "./policy"
export {
  newsMigrations,
} from "./store"

// One subscription's discovery: holdings read, a search turn, up to four searches and one final model turn bounded at 20 seconds by the model adapter. Shared by the job timeout and its claim expiry.
const jobDeadlineMs = 30_000
/** One cron batch entry: a full job plus slack for subscriptions that have nothing to do. */
export const newsEntryDeadlineMs = jobDeadlineMs + 2_000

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
  voice: (
    sessionId: string,
    action: NewsVoiceAction,
    utterance: string,
  ) => Effect.Effect<AssistantResponse, NewsError>
  linkedChatId: () => Effect.Effect<string | null, NewsError>
  detachTelegram: (chatId: string) => Effect.Effect<void, NewsError>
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
const telegramEnvelope = (body: unknown) => {
  const update = asObject(body),
    message = asObject(update?.message),
    callback = asObject(update?.callback_query),
    envelope = message ?? asObject(callback?.message),
    sender = asObject(message?.from ?? callback?.from),
    chat = asObject(envelope?.chat),
    senderId = telegramId(sender?.id),
    chatId = telegramId(chat?.id)
  if (
    !update
    || typeof update.update_id !== "number"
    || !Number.isSafeInteger(update.update_id)
    || update.update_id < 0
    || sender?.is_bot !== false
    || senderId === null
    || senderId !== chatId
    || chat?.type !== "private"
    || (message !== null && callback !== null)
  ) {
    throw newsFailure(
      "NEWS_WEBHOOK_OWNER",
      "A verified sender's own private chat is required",
    )
  }
  return { update, message, callback, chatId, senderId }
}
/** Consent is read from the actual current utterance, never a model flag or an earlier yes. */
export function newsVoiceConsentQuestion(
  action: NewsVoiceAction,
  utterance: string,
  subscriptionActive?: boolean,
): string | null {
  const text = utterance.toLowerCase().replaceAll("’", "'").trim()
  const uncertain =
    /\b(?:not|no|never|don't|do not|without|if|maybe|might|whether|example|imagine|should|how|what|why|explain|means?|someone)\b/
      .test(text.replaceAll("what you think i like", "my interests"))
  const subscribe = (/\bsubscribe\b/.test(text) && !/\bunsubscribe\b/.test(text)
    || /\b(?:enable|turn on|send me|start sending)\b.{0,40}\bnews\b/.test(text))
    && (/\b(?:news|holdings|watchlist)\b/.test(text)
      || text.includes("what you think i like")
      || /^(?:please\s+)?subscribe(?: me)?[.!\s]*$/.test(text))
  const request =
    /^(?:please\s+)?(?:subscribe\b|enable\b|turn on\b|send me\b|start sending\b|personaliz\w*\b|i (?:want|would like|consent|agree)\b|i'd like\b|can you\b)/
      .test(text)
  if (action.action === "subscribe" && (uncertain || !request || !subscribe)) {
    return "Do you want to subscribe to personalized news from your verified holdings and watchlist? Please say subscribe to news."
  }
  if (action.action === "research_on") {
    const research = /\b(?:my|our) research\b/.test(text)
      && /\bpersonaliz\w*\b/.test(text)
      && /\b(?:use|using|based on|include|allow|consent)\b/.test(text)
    if (
      uncertain
      || !request
      || !research
      || (subscriptionActive === false && !subscribe)
    ) {
      return "To opt in, say subscribe to news and use my research to personalize it. Only canonical research facts are used, never audio or analytics."
    }
  }
  if (
    action.action === "watch"
    && (uncertain || !/\b(?:watch|follow|track|watchlist)\b/.test(text))
  ) {
    return "Which exact asset do you want to add to your news watchlist?"
  }
  return null
}

/** A bound service never accepts a caller-selected subscription identity. */
function createSubscriberNews(
  deps: NewsDependencies,
  subscriptionId: string,
): NewsService {
  const now = deps.now ?? (() => Effect.runSync(Clock.currentTimeMillis)),
    id = deps.id ?? (() => Effect.runSync(Random.nextUUIDv4)),
    config = deps.config
  const store = createNewsStore(deps.db, now, subscriptionId),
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
        "SELECT error_code FROM news_jobs WHERE subscription_id=? AND status='failed' ORDER BY bucket DESC LIMIT 1",
        subscriptionId,
      )
      return {
        scheduler: !!config.cronToken,
        search: !!config.braveKey,
        sources: config.sourceHosts.length > 0,
        telegram: ![
          "TELEGRAM_BOT_TOKEN",
          "TELEGRAM_WEBHOOK_SECRET",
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
              .telegramWebhookSecret)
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
  const updateInterests = (input: unknown) =>
    Effect.gen(function*() {
      const update = yield* attempt(() =>
        strictDecode(NewsInterestUpdate, input)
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
              interest.assetIds.length === 0
              || interest.assetIds.some(asset => !permitted.has(asset))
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
          // Corrections invalidate queued relevance before any later dispatch.
          store.run(
            "DELETE FROM news_deliveries WHERE subscription_id=? AND status='queued'",
            subscriptionId,
          )
          store.run(
            "UPDATE news_subscriptions SET version=version+1,updated_at=? WHERE id=?",
            now(),
            subscriptionId,
          )
          return strictDecode(NewsInterestProfile, store.profile("settings"))
        })
      )
    })
  const personalize = (text: string) =>
    Effect.gen(function*() {
      const profile = yield* attempt(() =>
        strictDecode(NewsInterestProfile, store.profile("settings"))
      )
      const watch = /^\/(watch|unwatch) (okx) ([^\s]{1,256})$/.exec(text)
      const exclude = /^\/exclude ([A-Za-z0-9][A-Za-z0-9:._/-]{0,127})$/.exec(
        text,
      )
      if (text === "/reset") {
        yield* updateInterests({ watchlist: [], interests: [], exclusions: [] })
        yield* attempt(() => store.purgeInferredAndQueued())
        return
      }
      if (!watch && !exclude) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_COMMAND",
            "Use /watch or /unwatch okx <instrument-id>, /exclude <canonical topic-id>, or /reset",
          ),
        )
      }
      let watchlist = [...profile.watchlist]
      let interests = profile.interests.filter(interest =>
        interest.origin === "explicit"
      )
      const exclusions = [...profile.exclusions]
      if (watch) {
        const ref = yield* attempt(() =>
          strictDecode(InstrumentRef, { venue: watch[2], id: watch[3] })
        )
        const matches = (other: InstrumentRef) =>
          other.venue === ref.venue && other.id === ref.id
        if (watch[1] === "watch") {
          if (!watchlist.some(matches)) watchlist.push(ref)
        } else {
          watchlist = watchlist.filter(other => !matches(other))
          const removed = new Set(
            profile.assets.filter(asset => matches(asset.instrument)).map(
              asset => asset.id,
            ),
          )
          interests = interests.filter(interest =>
            !interest.assetIds.some(asset => removed.has(asset))
          )
        }
      } else if (exclude && !exclusions.includes(exclude[1]!)) {
        exclusions.push(exclude[1]!)
      }
      yield* updateInterests({
        watchlist,
        interests: interests.map(({ topicId, assetIds, reason }) => ({
          topicId,
          assetIds,
          reason,
        })),
        exclusions,
      })
    })
  const pair = () =>
    Effect.gen(function*() {
      if (
        (!config.personalAccount && !config.telegramOwnerId)
        || !config.telegramWebhookSecret
        || !/^[A-Za-z0-9_]{5,32}$/.test(config.telegramBotUsername)
        || (config.personalAccount
          && !/^[A-Za-z0-9_-]{22}$/.test(config.pairingPrefix ?? ""))
      ) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_SETUP",
            "Configure the private Telegram bot and tenant pairing prefix before pairing",
          ),
        )
      }
      return yield* attempt(() => {
        const row = store.subscription()
        if (row.chat_id !== null) {
          throw newsFailure(
            "NEWS_ALREADY_PAIRED",
            "This account is already linked to a private Telegram chat",
          )
        }
        const code = randomBytes(24).toString("base64url"),
          expiresAt = now() + 300_000
        store.run(
          "UPDATE news_subscriptions SET challenge_hash=?,challenge_expires=? WHERE id=?",
          digest(code),
          expiresAt,
          subscriptionId,
        )
        const payload = config.personalAccount
          ? `${config.pairingPrefix}_${code}`
          : code
        return {
          code,
          url: `https://t.me/${config.telegramBotUsername}?start=${payload}`,
          expiresAt,
        }
      })
    })
  const voice: NewsService["voice"] = (sessionId, input, utterance) =>
    Effect.gen(function*() {
      yield* deps.authorize(sessionId)
      const action = yield* attempt(() => strictDecode(NewsVoiceAction, input))
      const text = yield* attempt(() =>
        strictDecode(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
          utterance,
        )
      )
      const current = yield* attempt(() => store.view())
      const question = newsVoiceConsentQuestion(
        action,
        text,
        current.enabled && current.paired,
      )
      if (question) return { kind: "question", text: question } as const
      if (
        (!["watch", "unwatch", "subscribe"].includes(action.action) && action
              .instruments
              .length !== 0)
        || (action.action !== "mute" && action.minutes !== null)
        || (["watch", "unwatch"].includes(action.action)
          && action.instruments.length === 0)
      ) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_VOICE_SCHEMA",
            "News action fields do not match the requested operation",
          ),
        )
      }
      if (
        action.action === "watch" || action.action === "unwatch" || (action
              .action === "subscribe" && action.instruments.length > 0)
      ) {
        const profile = yield* attempt(() =>
          strictDecode(NewsInterestProfile, store.profile("settings"))
        )
        const matches = (ref: InstrumentRef) =>
          action.instruments.some(other =>
            other.venue === ref.venue && other.id === ref.id
          )
        const watchlist = action.action !== "unwatch"
          ? [
            ...profile.watchlist.filter(ref => !matches(ref)),
            ...action.instruments,
          ]
          : profile.watchlist.filter(ref => !matches(ref))
        const removed = new Set(
          profile.assets.filter(asset => matches(asset.instrument)).map(asset =>
            asset.id
          ),
        )
        yield* updateInterests({
          watchlist,
          interests: profile
            .interests
            .filter(interest =>
              interest.origin === "explicit"
              && (action.action !== "unwatch" || !interest
                .assetIds
                .some(id => removed.has(id)))
            )
            .map(({ topicId, assetIds, reason }) => ({
              topicId,
              assetIds,
              reason,
            })),
          exclusions: profile.exclusions,
        })
      }
      if (action.action === "watch" || action.action === "unwatch") {
        return {
          kind: "text",
          text: action.action === "watch"
            ? "News watchlist updated using verified assets."
            : "Assets removed from your news watchlist.",
        } as const
      }
      if (
        action.action === "pair"
        || ((action.action === "subscribe" || action.action === "research_on")
          && !current.paired)
      ) {
        if (current.paired) {
          return {
            kind: "text",
            text:
              "Telegram is already linked. Say subscribe to news to enable delivery.",
          } as const
        }
        const handoff = yield* pair()
        return yield* attempt(() =>
          strictDecode(AssistantResponse, {
            kind: "telegram_pairing",
            url: handoff.url,
            expiresAt: handoff.expiresAt,
            text:
              "Open Telegram on your phone and tap Start to link this account. Linking does not subscribe you. After linking, say subscribe to news; research personalization requires a separate explicit opt-in.",
          })
        )
      }
      if (action.action === "reset") {
        yield* personalize("/reset")
        return {
          kind: "text",
          text:
            "News interests and inferred personalization cleared. Delivery and research consent are unchanged.",
        } as const
      }
      yield* updateSubscription({
        enabled: action.action === "unsubscribe"
          ? false
          : ["subscribe", "research_on"].includes(action.action)
          ? true
          : current.enabled,
        researchConsent: action.action === "research_on"
          ? true
          : action.action === "research_off"
          ? false
          : current.researchConsent,
        mutedUntil: action.action === "mute"
          ? now() + (action.minutes ?? 60) * 60_000
          : current.mutedUntil,
        quietHours: current.quietHours,
      })
      const responses = {
        subscribe:
          "News subscribed using your verified holdings and explicit watchlist. Research personalization needs separate consent.",
        unsubscribe:
          "News delivery stopped; queued and inferred news personalization cleared.",
        mute: "News delivery muted.",
        research_on:
          "News subscribed with research personalization enabled. Only canonical research facts are used, never recordings or analytics.",
        research_off:
          "Research personalization disabled and its evidence cleared.",
      }
      return { kind: "text", text: responses[action.action] } as const
    })
  const linkedChatId = () => attempt(() => store.subscription().chat_id)
  const detachTelegram = (chatId: string) =>
    attempt(() =>
      store.transaction(() => {
        if (!/^[1-9][0-9]*$/.test(chatId)) {
          throw newsFailure(
            "NEWS_CHAT_ID",
            "Expected a verified private numeric Telegram chat",
          )
        }
        const row = store.subscription()
        if (row.chat_id !== chatId) return
        store.run(
          "UPDATE news_subscriptions SET enabled=0,research_consent=0,chat_id=NULL,challenge_hash=NULL,challenge_expires=NULL,consent_version=consent_version+1,version=version+1,updated_at=? WHERE id=?",
          now(),
          subscriptionId,
        )
        store.purgeInferredAndQueued()
      })
    )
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
      if (
        path === "/v1/news/readiness" && method === "GET"
      ) return yield* readiness()
      if (path === "/v1/news/subscription") {
        if (method === "GET") return yield* attempt(() => store.view())
        if (method === "PUT") return yield* updateSubscription(body)
      }
      if (path === "/v1/news/subscription/pair" && method === "POST") {
        yield* attempt(() => strictDecode(Empty, body))
        return yield* pair()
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
        if (method === "PUT") return yield* updateInterests(body)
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
        !config.telegramWebhookSecret.trim() || !secretMatches(
          headers.get("x-telegram-bot-api-secret-token") ?? "",
          config.telegramWebhookSecret,
        )
      ) {
        return yield* Effect.fail(
          newsFailure("NEWS_WEBHOOK_AUTH", "Invalid Telegram webhook secret"),
        )
      }
      const { update, message, callback, chatId, senderId } = yield* attempt(
        () => telegramEnvelope(body),
      )
      const linked = yield* linkedChatId()
      const expectedId = config.personalAccount
        ? linked
        : subscriptionId === legacySubscriptionId
        ? config.telegramOwnerId
        : subscriptionId.slice("telegram:".length)
      if (
        (expectedId !== null && senderId !== expectedId)
        || (config.personalAccount
          && linked === null
          && (callback || typeof message?.text !== "string" || !message
            .text
            .startsWith("/start ")))
      ) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_WEBHOOK_OWNER",
            "Telegram sender does not own this subscription",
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
      if (text.length > 512) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_COMMAND",
            "News commands are limited to 512 characters",
          ),
        )
      }
      const payload = text.startsWith("/start ") ? text.slice(7) : ""
      const prefix = `${config.pairingPrefix ?? ""}_`
      const challenge = config.personalAccount && payload.startsWith(prefix)
        ? payload.slice(prefix.length)
        : payload
      const start = /^[A-Za-z0-9_-]{32}$/.test(challenge) && (!config
          .personalAccount || (/^[A-Za-z0-9_-]{22}$/
            .test(config.pairingPrefix ?? "") && payload
            .startsWith(prefix)))
        ? challenge
        : null
      if (
        text.startsWith("/start ")
        && (!start || subscriptionId !== legacySubscriptionId || (!config
          .personalAccount && senderId !== config.telegramOwnerId))
      ) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_PAIR_INVALID",
            "Invalid pairing challenge or tenant prefix",
          ),
        )
      }
      if (start) {
        yield* attempt(() =>
          store.transaction(() => {
            const row = store.subscription()
            if (row.chat_id !== null) {
              throw newsFailure(
                "NEWS_PAIR_INVALID",
                "This account is already linked; a challenge cannot transfer it",
              )
            }
            if (
              store.get<{ id: string }>(
                "SELECT id FROM news_subscriptions WHERE chat_id=? AND id<>?",
                chatId,
                subscriptionId,
              )
            ) {
              throw newsFailure(
                "NEWS_PAIR_INVALID",
                "This private chat is already linked to another subscription",
              )
            }
            if (
              row.challenge_hash === null
              || row.challenge_expires === null
              || row.challenge_expires <= now()
              || !secretMatches(digest(start), row.challenge_hash)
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
      if (text === "/start") {
        if (config.personalAccount && linked === null) {
          return yield* Effect.fail(
            newsFailure(
              "NEWS_PAIR_REQUIRED",
              "Use the single-use phone handoff to link this account first",
            ),
          )
        }
        yield* attempt(() =>
          store.transaction(() => {
            const row = store.subscription()
            if (row.chat_id !== null && row.chat_id !== chatId) {
              throw newsFailure(
                "NEWS_PAIR_INVALID",
                "This subscription is linked to another private chat",
              )
            }
            if (row.chat_id === null) {
              store.run(
                "UPDATE news_subscriptions SET chat_id=?,version=version+1,updated_at=? WHERE id=?",
                chatId,
                now(),
                subscriptionId,
              )
            }
          })
        )
        return { ok: true } as const
      }
      const row = yield* attempt(() => store.subscription())
      if (row.chat_id !== chatId) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_PAIR_REQUIRED",
            "Start this bot in your own private chat with /start first",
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
      } else if (/^\/(?:watch|unwatch|exclude|reset)(?: |$)/.test(text)) {
        yield* personalize(text)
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
        if (
          typeof callback.data !== "string" || callback
              .data
              .length > 64 || typeof callback.id !== "string" || callback
              .id
              .length === 0 || callback.id.length > 256
        ) {
          return yield* Effect.fail(
            newsFailure("NEWS_CALLBACK", "Invalid news callback"),
          )
        }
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
              }. /watch okx <id>; /unsubscribe stops delivery.`
              : "Saved",
          )
        }
      } else if (text !== "/start") {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_COMMAND",
            "Use /start, /watch okx <instrument-id>, /unwatch, /exclude <topic-id>, /reset, /subscribe, /unsubscribe or /mute; no trading or chat replies",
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
        Effect.timeout(`${jobDeadlineMs} millis`),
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
              "SELECT bucket FROM news_jobs WHERE subscription_id=? AND status='running' AND expires_at>? LIMIT 1",
              subscriptionId,
              now(),
            )
          ) return "busy"
          return store
              .run(
                "INSERT OR IGNORE INTO news_jobs(subscription_id,bucket,owner,expires_at,status) VALUES (?,?,?,?,'running')",
                subscriptionId,
                bucket,
                owner,
                now() + jobDeadlineMs,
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
          "UPDATE news_jobs SET status='completed' WHERE subscription_id=? AND bucket=? AND owner=? AND status='running'",
          subscriptionId,
          bucket,
          owner,
        )
      })
      return yield* work.pipe(
        Effect.tapError(error =>
          attempt(() =>
            store.run(
              "UPDATE news_jobs SET status='failed',error_code=? WHERE subscription_id=? AND bucket=? AND owner=? AND status='running'",
              error.code,
              subscriptionId,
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
    config.cronToken.trim().length > 0 && secretMatches(token, config.cronToken)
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
    voice,
    linkedChatId,
    detachTelegram,
  }
}

/** Telegram identities are selected only after webhook authentication and private-chat verification. */
export function createNews(deps: NewsDependencies): NewsService {
  const now = deps.now ?? (() => Effect.runSync(Clock.currentTimeMillis))
  const owner = createSubscriberNews(deps, legacySubscriptionId)
  const store = createNewsStore(deps.db, now)
  const subscriber = (scope: string) =>
    scope === legacySubscriptionId
      ? owner
      : createSubscriberNews({
        ...deps,
        holdings: () => Effect.succeed({ assets: [], verifiedAt: now() }),
      }, scope)
  const detachTelegram: NewsService["detachTelegram"] = chatId =>
    Effect.gen(function*() {
      if (!/^[1-9][0-9]*$/.test(chatId)) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_CHAT_ID",
            "Expected a verified private numeric Telegram chat",
          ),
        )
      }
      const scopes = yield* attempt(() =>
        store.all<{ id: string }>(
          "SELECT id FROM news_subscriptions WHERE chat_id=?",
          chatId,
        )
      )
      for (const scope of scopes) {
        yield* subscriber(scope.id).detachTelegram(chatId)
      }
    })
  const webhook: NewsService["webhook"] = (headers, body) =>
    Effect.gen(function*() {
      if (
        !deps.config.telegramWebhookSecret.trim() || !secretMatches(
          headers.get("x-telegram-bot-api-secret-token") ?? "",
          deps.config.telegramWebhookSecret,
        )
      ) {
        return yield* Effect.fail(
          newsFailure("NEWS_WEBHOOK_AUTH", "Invalid Telegram webhook secret"),
        )
      }
      const { senderId } = yield* attempt(() => telegramEnvelope(body))
      if (deps.config.personalAccount) {
        return yield* owner.webhook(headers, body)
      }
      const scope = senderId === deps.config.telegramOwnerId
        ? legacySubscriptionId
        : `telegram:${senderId}`
      return yield* subscriber(scope).webhook(headers, body)
    })
  if (deps.config.personalAccount) return { ...owner, webhook }
  const tick: NewsService["tick"] = () =>
    Effect.gen(function*() {
      if (!deps.config.cronToken.trim()) {
        return { status: "disabled", searched: 0, accepted: 0 }
      }
      const bucket = Math.floor(now() / 60_000)
      const subscriptions = yield* attempt(() =>
        store.all<{ id: string }>(
          "SELECT s.id FROM news_subscriptions s LEFT JOIN news_jobs j ON j.subscription_id=s.id WHERE s.enabled=1 AND NOT EXISTS (SELECT 1 FROM news_jobs current WHERE current.subscription_id=s.id AND current.bucket=?) GROUP BY s.id ORDER BY COALESCE(MAX(j.bucket),-1),s.updated_at,s.id LIMIT 5",
          bucket,
        )
      )
      if (subscriptions.length === 0) {
        const state = yield* attempt(() => ({
          enabled: store
            .get<{ n: number }>(
              "SELECT COUNT(*) AS n FROM news_subscriptions WHERE enabled=1",
            )!
            .n,
          busy: store.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM news_jobs j JOIN news_subscriptions s ON s.id=j.subscription_id WHERE s.enabled=1 AND j.status='running' AND j.expires_at>?",
            now(),
          )!
            .n > 0,
        }))
        return {
          status: state.enabled === 0
            ? "disabled"
            : state.busy
            ? "busy"
            : "replayed",
          searched: 0,
          accepted: 0,
        }
      }
      let searched = 0, accepted = 0, status = "empty"
      let failure: NewsError | undefined
      const started = now()
      for (const subscription of subscriptions) {
        // A job that cannot finish inside this entry waits for the next minute; the fairness order visits it first.
        if (now() - started > newsEntryDeadlineMs - jobDeadlineMs) break
        const result = yield* subscriber(subscription.id).tick().pipe(
          Effect.catch(error => {
            failure ??= error
            return Effect.succeed({
              status: "failed",
              searched: 0,
              accepted: 0,
            })
          }),
        )
        searched += result.searched
        accepted += result.accepted
        if (
          subscriptions.length === 1 || result.status === "completed"
        ) status = result.status
      }
      if (failure) return yield* Effect.fail(failure)
      return { status, searched, accepted }
    })
  return { ...owner, webhook, tick, detachTelegram }
}
