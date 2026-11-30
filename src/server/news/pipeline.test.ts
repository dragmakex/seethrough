/** @effect-diagnostics asyncFunction:skip-file */
// Bun fixture callbacks and injected fetch fakes intentionally use the runner's Promise API.
import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import type { NewsAsset } from "../../../packages/contracts/src/news-profile"
import { NewsItem } from "../../../packages/contracts/src/telegram"
import type { ModelClient, ModelMessage } from "../model"
import { createNews, newsMigrations } from "./service"
import { createNewsStore, subscriptionId } from "./store"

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
import * as Schema from "effect/Schema"
import { Candidate, strictDecode } from "./policy"

const databases: Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
const initial = Date.UTC(2026, 10, 27, 12)
const assets: NewsAsset[] = Array.makeBy(
  11,
  i => ({
    id: `asset-${i.toString().padStart(2, "0")}`,
    instrument: { venue: "okx", id: `asset-${i}` },
    label: `Issuer ${i}`,
    aliases: [`Ticker${i}`],
  }),
)
const config = {
  cronToken: "cron",
  braveKey: "brave",
  sourceHosts: ["issuer.example"],
  telegramToken: "telegram",
  telegramWebhookSecret: "secret",
  telegramOwnerId: "42",
  telegramBotUsername: "see_through_bot",
}
function toolCandidates(messages: readonly ModelMessage[]) {
  const message = [...messages].reverse().find(item => item.role === "tool")
  return message
    ? strictDecode(Schema.Array(Candidate), JSON.parse(message.content ?? "[]"))
    : null
}

test("actual tool search commits shared inbox and outbox before Telegram; replay skips duplicate summarization", async () => {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  db.exec("PRAGMA foreign_keys=ON")
  applyNewsMigrations(db)
  let clock = initial,
    modelCalls = 0,
    searches = 0,
    sends = 0,
    sequence = 0,
    corrected = false
  const store = createNewsStore(db, () => clock)
  store.subscription()
  store.run(
    "UPDATE news_subscriptions SET enabled=1,chat_id='42' WHERE id=?",
    subscriptionId,
  )
  const model: ModelClient = {
    complete: (messages) => {
      modelCalls++
      const candidates = toolCandidates(messages)
      if (candidates === null) {
        return Effect.succeed({
          content: null,
          reasoning_content: "Continue from the verified asset search.",
          tool_calls: [{
            id: "search",
            type: "function",
            function: {
              name: "search_news",
              arguments: JSON.stringify({
                query: "Issuer 0 filing",
                assetIds: [assets[0]!.id],
              }),
            },
          }],
        })
      }
      expect(
        messages
          .find(message => message.role === "assistant")
          ?.reasoning_content,
      )
        .toBe("Continue from the verified asset search.")
      const source = candidates[0]!
      return Effect.succeed({
        tool_calls: [],
        content: JSON.stringify({
          selections: [{
            selection: {
              assetIds: [assets[0]!.id],
              sourceIds: [source.id],
              headline: corrected
                ? `Correction: ${source.headline}`
                : source.headline,
              summary: source.excerpt,
            },
            reason: "Issuer filing for a verified holding",
            evidenceIds: [source.id],
            correctionOf: corrected ? store.items()[0]!.id : null,
          }],
          profile: {
            interests: [{
              topicId: assets[0]!.id,
              assetIds: [assets[0]!.id],
              evidenceIds: [`asset:${assets[0]!.id}`],
              reason: "Verified asset identity",
            }],
          },
        }),
      })
    },
  }
  const fetcher = (async (input: RequestInfo | URL) => {
    if (String(input).includes("api.search.brave.com")) {
      searches++
      return Response.json({
        results: [{
          url: "https://issuer.example/filing?utm_source=tracking",
          title: "Issuer 0 filing",
          description: corrected
            ? "Issuer 0 corrected its filing."
            : "Issuer 0 published a filing.",
          meta_url: { hostname: "Issuer" },
        }],
      })
    }
    sends++
    expect(store.readItems()).toHaveLength(sends)
    expect(
      store
        .get<{ status: string }>(
          "SELECT status FROM news_deliveries WHERE status='transmitting'",
        )
        ?.status,
    )
      .toBe("transmitting")
    return Response.json({
      ok: true,
      result: { chat: { id: 42 }, message_id: 6 + sends },
    })
  }) as typeof fetch
  const service = createNews({
    db,
    config,
    model,
    prompt: "Read-only news",
    authorize: () => Effect.void,
    resolveAssets: () => Effect.succeed([assets[0]!]),
    holdings: () => Effect.succeed({ assets: [assets[0]!], verifiedAt: clock }),
    now: () => clock,
    id: () => `news-${++sequence}`,
    fetch: fetcher,
  })
  expect(await Effect.runPromise(service.tick())).toMatchObject({
    status: "completed",
    searched: 1,
    accepted: 1,
  })
  expect(
    store.get<{ status: string; message_id: number }>(
      "SELECT status,message_id FROM news_deliveries",
    ),
  )
    .toMatchObject({ status: "sent", message_id: 7 })
  expect(store.profile("discovery").interests).toMatchObject([{
    origin: "holdings",
    topicId: assets[0]!.id,
  }])
  expect(store.readItems()[0]?.sources[0]?.url).toBe(
    "https://issuer.example/filing",
  )
  clock += 60_000
  expect(await Effect.runPromise(service.tick())).toMatchObject({ accepted: 0 })
  expect(searches).toBe(2)
  expect(sends).toBe(1)
  expect(modelCalls).toBe(3)
  const original = store.items()[0]!.id
  corrected = true
  clock += 60_000
  expect(await Effect.runPromise(service.tick())).toMatchObject({ accepted: 1 })
  expect(store.items()[0]?.correction_of).toBe(original)
  expect(store.readItems()[0]?.headline.startsWith("Correction:")).toBe(true)
  expect(sends).toBe(2)
})

test("rotating due assets cap ten without starving the eleventh and overlapping ticks do not call providers", async () => {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  applyNewsMigrations(db)
  let clock = initial, calls = 0, sequence = 0
  const due: string[][] = []
  const model: ModelClient = {
    complete: messages => {
      calls++
      const context = JSON.parse(messages[1]!.content!) as {
        dueAssets: NewsAsset[]
      }
      due.push(context.dueAssets.map(asset => asset.id))
      return Effect.succeed({
        content: JSON.stringify({ selections: [], profile: { interests: [] } }),
        tool_calls: [],
      })
    },
  }
  const store = createNewsStore(db, () => clock)
  store.subscription()
  store.run(
    "UPDATE news_subscriptions SET enabled=1,chat_id='42' WHERE id=?",
    subscriptionId,
  )
  const service = createNews({
    db,
    config,
    model,
    prompt: "Read-only news",
    authorize: () => Effect.void,
    resolveAssets: () => Effect.succeed(assets),
    holdings: () => Effect.succeed({ assets, verifiedAt: clock }),
    now: () => clock,
    id: () => `id-${++sequence}`,
    fetch: async () => {
      throw new Error("No network expected")
    },
  })
  store.run(
    "INSERT INTO news_jobs(subscription_id,bucket,owner,expires_at,status) VALUES (?,?,?,?,'running')",
    subscriptionId,
    Math.floor(clock / 60_000),
    "other",
    clock + 40_000,
  )
  expect(await Effect.runPromise(service.tick())).toMatchObject({
    status: "busy",
  })
  expect(calls).toBe(0)
  clock += 60_000
  await expect(Effect.runPromise(service.tick())).rejects.toBeDefined()
  clock += 60_000
  await expect(Effect.runPromise(service.tick())).rejects.toBeDefined()
  expect(due[0]).toHaveLength(10)
  expect(due[1]).toHaveLength(10)
  expect(new Set(due.flat()).size).toBe(11)
})

test("mute, three-per-dispatch, ten-per-hour and UNKNOWN delivery all obey durable quota", async () => {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  applyNewsMigrations(db)
  let sequence = 0, sends = 0
  const store = createNewsStore(db, () => initial)
  store.subscription()
  store.run(
    "UPDATE news_subscriptions SET enabled=1,chat_id='42',muted_until=? WHERE id=?",
    initial + 60_000,
    subscriptionId,
  )
  const model: ModelClient = {
    complete: () => Effect.succeed({ tool_calls: [], content: "{}" }),
  }
  const service = createNews({
    db,
    config,
    model,
    prompt: "Read-only news",
    authorize: () => Effect.void,
    resolveAssets: () => Effect.succeed([]),
    holdings: () => Effect.succeed({ assets: [], verifiedAt: initial }),
    now: () => initial,
    id: () => `delivery-${++sequence}`,
    fetch: async () => {
      sends++
      return Response.json({
        ok: true,
        result: { chat: { id: 42 }, message_id: sends },
      })
    },
  })
  for (let i = 0; i < 12; i++) {
    const news = strictDecode(NewsItem, {
      id: `story-${i}`,
      assets: [assets[0]!.instrument],
      headline: "Issuer filing",
      summary: "Issuer 0 published a filing.",
      sources: [{
        id: "source",
        url: "https://issuer.example/filing",
        publisher: "Issuer",
        publishedAt: null,
        retrievedAt: initial,
      }],
      discoveredAt: initial,
    })
    store.run(
      "INSERT INTO news_items(id,subscription_id,json,fingerprint,story_key,group_key,reason,evidence_ids,discovered_at) VALUES (?,?,?,?,?,?,?,?,?)",
      news.id,
      subscriptionId,
      JSON.stringify(news),
      news.id,
      news.id,
      news.id,
      "Relevant filing",
      "[]",
      initial,
    )
    store.queue(news.id, `queue-${i}`)
  }
  await Effect.runPromise(
    service.handle("owner", "/v1/news/story-0/notify", "POST", {}),
  )
  expect(sends).toBe(0)
  store.run(
    "UPDATE news_subscriptions SET muted_until=NULL WHERE id=?",
    subscriptionId,
  )
  await Effect.runPromise(
    service.handle("owner", "/v1/news/story-0/notify", "POST", {}),
  )
  expect(sends).toBe(3)
  for (let i = 0; i < 4; i++) {
    await Effect.runPromise(
      service.handle("owner", "/v1/news/story-0/notify", "POST", {}),
    )
  }
  expect(sends).toBe(10)
  expect(
    store
      .get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM news_deliveries WHERE status='queued'",
      )
      ?.n,
  )
    .toBe(2)
})
