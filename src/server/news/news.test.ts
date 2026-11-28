/** @effect-diagnostics asyncFunction:skip-file */
// Bun fixture callbacks and injected fetch fakes intentionally use the runner's Promise API.
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import type {
  NewsAsset,
  NewsInterestProfile,
} from "../../../packages/contracts/src/news-profile"
import type { ModelClient } from "../model"
import { createNews, newsMigrations, type NewsService } from "./service"

const applyNewsMigrations = (db: Database) => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS news_migrations (version INTEGER PRIMARY KEY)",
  )
  for (const migration of newsMigrations) {
    db.exec(migration.sql)
    db.query("INSERT INTO news_migrations(version) VALUES(?)").run(
      migration.version,
    )
  }
}
import { createNewsAdapters, type NewsConfig, type NewsFetch } from "./adapters"
import {
  type Candidate,
  canonicalUrl,
  hydrateDecision,
  isQuiet,
  NewsDecision,
  newsFailure,
  strictDecode,
} from "./policy"
import { createNewsStore, DAY, type NewsStore, subscriptionId } from "./store"

const databases: Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
const clock = Date.UTC(2026, 10, 27, 12)
const asset: NewsAsset = {
  id: "okx:BTC",
  instrument: { venue: "okx", id: "BTC-USDT" },
  label: "Bitcoin",
  aliases: ["BTC"],
}
const config: NewsConfig = {
  cronToken: "cron-private",
  braveKey: "brave-private",
  sourceHosts: ["issuer.example"],
  telegramToken: "telegram-private",
  telegramWebhookSecret: "webhook-private",
  telegramOwnerId: "42",
  telegramBotUsername: "see_through_bot",
}
const profile: NewsInterestProfile = {
  subscriptionId,
  version: 0,
  researchConsent: false,
  holdingsVerifiedAt: clock,
  holdingsStale: false,
  assets: [asset],
  watchlist: [],
  interests: [],
  exclusions: [],
  updatedAt: clock,
}
const candidate: Candidate = {
  id: "source-1",
  providerId: "provider-1",
  assetIds: [asset.id],
  url: "https://issuer.example/filing",
  publisher: "Issuer",
  headline: "Bitcoin filing published",
  excerpt: "Bitcoin issuer published a filing.",
  publishedAt: null,
  retrievedAt: clock,
}
interface Fixture {
  db: Database
  service: NewsService
  store: NewsStore
  advance: (ms: number) => void
  calls: () => number
}
function fixture(
  options: {
    fetch?: NewsFetch
    model?: ModelClient
    assets?: readonly NewsAsset[]
  } = {},
): Fixture {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  db.exec("PRAGMA foreign_keys=ON")
  applyNewsMigrations(db)
  let time = clock, sequence = 0, providerCalls = 0
  const model: ModelClient = options.model ?? {
    complete: () => {
      providerCalls++
      return Effect.succeed({
        content: JSON.stringify({ selections: [], profile: { interests: [] } }),
        tool_calls: [],
      })
    },
  }
  const service = createNews({
    db,
    config,
    model,
    prompt:
      "Informational news only. No trading. Use only supplied verified sources.",
    now: () => time,
    id: () => `id-${++sequence}`,
    authorize: session =>
      session === "owner"
        ? Effect.void
        : Effect.fail(newsFailure("AUTH", "Not owner")),
    resolveAssets: () => Effect.succeed(options.assets ?? [asset]),
    holdings: () =>
      Effect.succeed({ assets: options.assets ?? [asset], verifiedAt: time }),
    fetch: options.fetch ?? (async () => {
      providerCalls++
      throw new Error("Unexpected network")
    }),
  })
  return {
    db,
    service,
    store: createNewsStore(db, () => time),
    advance: (ms: number) => {
      time += ms
    },
    calls: () => providerCalls,
  }
}
async function pair(f: Fixture) {
  const pairing = await Effect.runPromise(
    f.service.handle("owner", "/v1/news/subscription/pair", "POST", {}),
  ) as { code: string }
  await Effect.runPromise(
    f.service.webhook(
      new Headers({
        "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
      }),
      {
        update_id: 1,
        message: {
          from: { is_bot: false, id: 42 },
          chat: { id: 42, type: "private" },
          text: `/start ${pairing.code}`,
        },
      },
    ),
  )
}
async function enable(f: Fixture) {
  await pair(f)
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/subscription", "PUT", {
      enabled: true,
      researchConsent: false,
      mutedUntil: null,
      quietHours: null,
    }),
  )
}
function seed(f: Fixture, newsId = "story-1") {
  const news = {
    id: newsId,
    assets: [asset.instrument],
    headline: candidate.headline,
    summary: candidate.excerpt,
    sources: [{
      id: candidate.id,
      url: candidate.url,
      publisher: candidate.publisher,
      publishedAt: null,
      retrievedAt: clock,
    }],
    discoveredAt: clock,
  }
  f.store.run(
    "INSERT INTO news_items(id,subscription_id,json,fingerprint,story_key,group_key,reason,evidence_ids,discovered_at) VALUES (?,?,?,?,?,?,?,?,?)",
    newsId,
    subscriptionId,
    JSON.stringify(news),
    newsId,
    newsId,
    newsId,
    "Verified filing",
    JSON.stringify([candidate.id]),
    clock,
  )
  return news
}

describe("news consent and durable delivery", () => {
  test("disabled and empty subscriptions never call providers", async () => {
    const f = fixture({ assets: [] })
    expect(await Effect.runPromise(f.service.tick())).toMatchObject({
      status: "disabled",
    })
    await enable(f)
    expect(await Effect.runPromise(f.service.tick())).toMatchObject({
      status: "empty",
    })
    expect(f.calls()).toBe(0)
  })
  test("pairing is single use and never subscribes; non-owner/group updates are denied", async () => {
    const f = fixture()
    await pair(f)
    expect(f.store.view()).toMatchObject({
      enabled: false,
      paired: true,
      researchConsent: false,
    })
    await expect(
      Effect.runPromise(f
        .service
        .webhook(
          new Headers({
            "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
          }),
          {
            update_id: 2,
            message: {
              from: { is_bot: false, id: 43 },
              chat: { id: 43, type: "private" },
              text: "/subscribe",
            },
          },
        )),
    )
      .rejects
      .toBeDefined()
    await expect(
      Effect.runPromise(f
        .service
        .handle("stranger", "/v1/news/interests", "GET", {})),
    )
      .rejects
      .toBeDefined()
  })
  test("owner commands are deduplicated without re-enabling a revoked subscription", async () => {
    const f = fixture()
    await enable(f)
    const headers = new Headers({
      "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
    })
    const update = {
      update_id: 2,
      message: {
        from: { is_bot: false, id: 42 },
        chat: { id: 42, type: "private" },
        text: "/subscribe",
      },
    }
    await Effect.runPromise(f.service.webhook(headers, update))
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/subscription", "PUT", {
        enabled: false,
        researchConsent: false,
        mutedUntil: null,
        quietHours: null,
      }),
    )
    await Effect.runPromise(f.service.webhook(headers, update))
    expect(f.store.view().enabled).toBe(false)
  })
  test("reset and unsubscribe preserve explicit preferences and ambiguous transmissions", async () => {
    const f = fixture()
    await enable(f)
    seed(f)
    seed(f, "story-2")
    f.store.queue("story-1", "queued")
    f.store.queue("story-2", "unknown")
    f.store.run(
      "UPDATE news_deliveries SET status='unknown' WHERE id='unknown'",
    )
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/interests", "PUT", {
        watchlist: [asset.instrument],
        interests: [{
          topicId: "filings",
          assetIds: [asset.id],
          reason: "Explicit preference",
        }],
        exclusions: [],
      }),
    )
    f.store.queue("story-1", "queued-again")
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/subscription", "PUT", {
        enabled: false,
        researchConsent: false,
        mutedUntil: null,
        quietHours: null,
      }),
    )
    expect(
      f.store.all<{ status: string }>("SELECT status FROM news_deliveries"),
    )
      .toEqual([{ status: "unknown" }])
    expect(f.store.profile("settings").interests).toMatchObject([{
      origin: "explicit",
      topicId: "filings",
    }])
  })
  test("timeout after possible Telegram transmission becomes UNKNOWN and is never resent", async () => {
    let sends = 0
    const f = fixture({
      fetch: async () => {
        sends++
        throw new Error("connection lost after write")
      },
    })
    await enable(f)
    seed(f)
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/story-1/notify", "POST", {}),
    )
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/story-1/notify", "POST", {}),
    )
    expect(sends).toBe(1)
    expect(
      f
        .store
        .get<{ status: string }>("SELECT status FROM news_deliveries")
        ?.status,
    )
      .toBe("unknown")
    expect(await Effect.runPromise(f.service.inbox("owner"))).toHaveLength(1)
  })
  test("expired transmitting rows recover to UNKNOWN without replay", () => {
    const f = fixture()
    f.store.subscription()
    seed(f)
    f.store.run(
      "INSERT INTO news_deliveries(id,subscription_id,news_id,chat_id,status,next_at,started_at,updated_at) VALUES ('crashed',?,?,'42','transmitting',?,?,?)",
      subscriptionId,
      "story-1",
      clock,
      clock - 50_000,
      clock,
    )
    f.store.recover()
    expect(
      f
        .store
        .get<{ status: string }>("SELECT status FROM news_deliveries")
        ?.status,
    )
      .toBe("unknown")
  })
  test("Telegram retry_after is proven not sent and delayed, never an immediate resend", async () => {
    let sends = 0
    const f = fixture({
      fetch: async () => {
        sends++
        return Response.json({
          ok: false,
          error_code: 429,
          parameters: { retry_after: 120 },
        }, { status: 429 })
      },
    })
    await enable(f)
    seed(f)
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/story-1/notify", "POST", {}),
    )
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/story-1/notify", "POST", {}),
    )
    expect(sends).toBe(1)
    expect(
      f.store.get<{ status: string; next_at: number }>(
        "SELECT status,next_at FROM news_deliveries",
      ),
    )
      .toMatchObject({ status: "queued", next_at: clock + 120_000 })
  })
  test("minute bucket is claimed once even if the model fails", async () => {
    const f = fixture()
    await enable(f)
    await expect(Effect.runPromise(f.service.tick())).rejects.toBeDefined()
    expect(await Effect.runPromise(f.service.tick())).toMatchObject({
      status: "replayed",
    })
    expect(f.calls()).toBe(1)
  })
  test("read state is per device, unrelated to Telegram acceptance", async () => {
    const f = fixture()
    f.store.subscription()
    seed(f)
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/story-1/read", "POST", {
        deviceId: "g2",
      }),
    )
    expect(
      f.store.all<{ device_id: string }>("SELECT device_id FROM news_reads"),
    )
      .toEqual([{ device_id: "g2" }])
    expect(f.store.all("SELECT * FROM news_deliveries")).toHaveLength(0)
  })
})

describe("strict grounded news boundaries", () => {
  const decision = () =>
    strictDecode(NewsDecision, {
      selections: [{
        selection: {
          assetIds: [asset.id],
          sourceIds: [candidate.id],
          headline: candidate.headline,
          summary: candidate.excerpt,
        },
        reason: "Relevant Bitcoin filing",
        evidenceIds: [candidate.id],
        correctionOf: null,
      }],
      profile: { interests: [] },
    })
  test("rejects fabricated citations, assets, future dates, unsupported numbers and malicious props", () => {
    expect(
      hydrateDecision(
        decision(),
        [candidate],
        profile,
        clock,
        () => "news",
        new Set(),
      ),
    )
      .toHaveLength(1)
    const value = decision()
    const invented = {
      ...value,
      selections: value.selections.map(entry => ({
        ...entry,
        selection: { ...entry.selection, sourceIds: ["invented"] },
      })),
    }
    expect(() =>
      hydrateDecision(
        invented,
        [candidate],
        profile,
        clock,
        () => "news",
        new Set(),
      )
    )
      .toThrow()
    expect(() =>
      hydrateDecision(
        decision(),
        [{ ...candidate, publishedAt: clock + 1 }],
        profile,
        clock,
        () => "news",
        new Set(),
      )
    )
      .toThrow()
    const number = {
      ...value,
      selections: value.selections.map(entry => ({
        ...entry,
        selection: { ...entry.selection, summary: "Bitcoin grew 900 percent." },
      })),
    }
    expect(() =>
      hydrateDecision(
        number,
        [candidate],
        profile,
        clock,
        () => "news",
        new Set(),
      )
    )
      .toThrow()
    expect(() =>
      strictDecode(NewsDecision, { ...decision(), submitOrder: true })
    )
      .toThrow()
  })
  test("only exact allowlisted HTTPS hosts and stripped tracking reach citations", () => {
    expect(
      canonicalUrl(
        "https://issuer.example/a?utm_source=spam&b=1#part",
        config.sourceHosts,
      ),
    )
      .toBe("https://issuer.example/a?b=1")
    for (
      const url of [
        "http://issuer.example/a",
        "https://issuer.example.evil/a",
        "https://issuer.example@evil.example/a",
        "https://issuer.example:444/a",
      ]
    ) expect(canonicalUrl(url, config.sourceHosts)).toBeNull()
  })
  test("quiet hours handle UTC offsets and midnight", () => {
    expect(
      isQuiet(clock, {
        startMinute: 23 * 60,
        endMinute: 7 * 60,
        utcOffsetMinutes: 12 * 60,
      }),
    )
      .toBe(true)
    expect(
      isQuiet(clock, {
        startMinute: 23 * 60,
        endMinute: 7 * 60,
        utcOffsetMinutes: 0,
      }),
    )
      .toBe(false)
  })
  test("Brave future timestamps are rejected; unknown publication stays unknown", async () => {
    const adapters = createNewsAdapters(config, async () =>
      Response.json({
        results: [{
          url: "https://issuer.example/filing",
          title: "Bitcoin filing",
          description: "Bitcoin filed.",
          meta_url: { hostname: "Issuer" },
          page_age: DateTime.formatIso(DateTime.makeUnsafe(clock + DAY)),
        }, {
          url: "https://issuer.example/unknown",
          title: "Bitcoin filing",
          description: "Bitcoin filed.",
          meta_url: { hostname: "Issuer" },
        }],
      }), () => clock)
    const results = await Effect.runPromise(
      adapters.search("Bitcoin", [asset.id]),
    )
    expect(results).toHaveLength(1)
    expect(results[0]?.publishedAt).toBeNull()
  })
  test("model profile cannot invent interests or use research evidence without consent", () => {
    const value = {
      ...decision(),
      profile: {
        interests: [{
          topicId: "invented",
          assetIds: [asset.id],
          evidenceIds: ["fake"],
          reason: "Invented relevance",
        }],
      },
    }
    expect(() =>
      hydrateDecision(
        value,
        [candidate],
        profile,
        clock,
        () => "news",
        new Set(),
      )
    )
      .toThrow()
  })
})

test("consented research evidence expires and reset preserves explicit watchlist and exclusions", async () => {
  const f = fixture()
  await enable(f)
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/interests", "PUT", {
      watchlist: [asset.instrument],
      interests: [{
        topicId: "filings",
        assetIds: [asset.id],
        reason: "Explicit filing interest",
      }],
      exclusions: ["rumours"],
    }),
  )
  await expect(
    Effect.runPromise(f
      .service
      .recordResearchEvidence("owner", {
        id: "evidence",
        topicId: "filings",
        assetIds: [asset.id],
        observedAt: clock,
      })),
  )
    .rejects
    .toBeDefined()
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/subscription", "PUT", {
      enabled: true,
      researchConsent: true,
      mutedUntil: null,
      quietHours: null,
    }),
  )
  await Effect.runPromise(
    f.service.recordResearchEvidence("owner", {
      id: "evidence",
      topicId: "filings",
      assetIds: [asset.id],
      observedAt: clock,
    }),
  )
  f.store.run(
    "INSERT INTO news_interests(subscription_id,topic_id,origin,json) VALUES (?,?,'research',?)",
    subscriptionId,
    "filings",
    JSON.stringify({
      topicId: "filings",
      assetIds: [asset.id],
      origin: "research",
      reason: "Consented interest",
      evidenceIds: ["evidence"],
      lastObservedAt: clock,
      expiresAt: clock + 30 * DAY,
    }),
  )
  expect(
    f.store.profile("discovery").interests.some(interest =>
      interest.origin === "research"
    ),
  )
    .toBe(true)
  f.advance(30 * DAY + 1)
  expect(
    f.store.profile("discovery").interests.some(interest =>
      interest.origin === "research"
    ),
  )
    .toBe(false)
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/interests", "DELETE", {}),
  )
  expect(f.store.profile("settings")).toMatchObject({
    watchlist: [asset.instrument],
    exclusions: ["rumours"],
    interests: [{ origin: "explicit", topicId: "filings" }],
  })
  expect(f.store.all("SELECT * FROM news_evidence")).toHaveLength(0)
  expect(f.store.view().enabled).toBe(true)
})

test("stale holdings never masquerade as explicit watchlist assets", () => {
  const f = fixture()
  f.store.subscription()
  f.store.run(
    "INSERT INTO news_assets(subscription_id,asset_id,origin,json) VALUES (?,?,'holdings',?)",
    subscriptionId,
    asset.id,
    JSON.stringify(asset),
  )
  f.store.run(
    "UPDATE news_subscriptions SET holdings_verified_at=? WHERE id=?",
    clock - 16 * 60_000,
    subscriptionId,
  )
  expect(f.store.profile("discovery")).toMatchObject({
    holdingsStale: true,
    assets: [],
    watchlist: [],
  })
  f.store.run(
    "INSERT INTO news_assets(subscription_id,asset_id,origin,json) VALUES (?,?,'watchlist',?)",
    subscriptionId,
    asset.id,
    JSON.stringify(asset),
  )
  expect(f.store.profile("discovery")).toMatchObject({
    holdingsStale: true,
    assets: [asset],
    watchlist: [asset.instrument],
  })
})

test("editing excluded preferences preserves explicit interests without restoring discovery scope", async () => {
  const f = fixture()
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/interests", "PUT", {
      watchlist: [asset.instrument],
      interests: [{
        topicId: "filings",
        assetIds: [asset.id],
        reason: "Explicit filing interest",
      }],
      exclusions: [asset.id],
    }),
  )
  const settings = await Effect.runPromise(
    f.service.handle("owner", "/v1/news/interests", "GET", {}),
  ) as NewsInterestProfile
  expect(settings.assets).toEqual([asset])
  expect(settings.interests).toMatchObject([{
    topicId: "filings",
    origin: "explicit",
  }])
  expect(f.store.profile("discovery")).toMatchObject({
    assets: [],
    interests: [],
  })
  await Effect.runPromise(
    f.service.handle("owner", "/v1/news/interests", "PUT", {
      watchlist: settings.watchlist,
      interests: settings.interests.filter(x => x.origin === "explicit").map((
        { topicId, assetIds, reason },
      ) => ({ topicId, assetIds, reason })),
      exclusions: [...settings.exclusions, "rumours"],
    }),
  )
  expect(f.store.profile("settings").interests).toMatchObject([{
    topicId: "filings",
    origin: "explicit",
  }])
  expect(f.store.profile("discovery")).toMatchObject({
    assets: [],
    interests: [],
  })
})
