/** @effect-diagnostics asyncFunction:skip-file */
import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { PlatformError } from "../../../packages/contracts/src/errors"
import type {
  NewsAsset,
  NewsInterestProfile,
} from "../../../packages/contracts/src/news-profile"
import type { ModelClient } from "../model"
import { newsFailure } from "./policy"
import { createNews, newsMigrations } from "./service"
import { createNewsStore } from "./store"

const databases: Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
const initial = Date.UTC(2026, 10, 28, 12)
function fixture(failSubscriber?: string) {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  db.exec("PRAGMA foreign_keys=ON")
  for (const migration of newsMigrations) db.exec(migration.sql)
  let sequence = 0, updateId = 0, time = initial, holdingsCalls = 0
  const contexts: NewsInterestProfile[] = []
  const deliveries: { chat_id: string; text: string }[] = []
  const model: ModelClient = {
    complete: messages => {
      const context = JSON.parse(
        messages.find(message => message.role === "user")!.content!,
      ) as { profile: NewsInterestProfile }
      contexts.push(context.profile)
      if (context.profile.subscriptionId === failSubscriber) {
        return Effect.fail(
          new PlatformError({ code: "MODEL", message: "Unavailable" }),
        )
      }
      const asset = context.profile.assets[0]!
      const tool = messages.find(message => message.role === "tool")
      if (!tool) {
        return Effect.succeed({
          content: null,
          tool_calls: [{
            id: "search",
            type: "function" as const,
            function: {
              name: "search_news",
              arguments: JSON.stringify({
                query: asset.label,
                assetIds: [asset.id],
              }),
            },
          }],
        })
      }
      const source = JSON.parse(tool.content!)[0]
      return Effect.succeed({
        tool_calls: [],
        content: JSON.stringify({
          selections: [{
            selection: {
              assetIds: [asset.id],
              sourceIds: [source.id],
              headline: source.headline,
              summary: source.excerpt,
            },
            reason: "Explicit watchlist",
            evidenceIds: [source.id],
            correctionOf: null,
          }],
          profile: { interests: [] },
        }),
      })
    },
  }
  const config = {
    cronToken: "cron-fixture",
    braveKey: "search-fixture",
    sourceHosts: ["issuer.example"],
    telegramToken: "bot-fixture",
    telegramWebhookSecret: "webhook-fixture",
    telegramOwnerId: "42",
    telegramBotUsername: "seethrough_bot",
  }
  const service = createNews({
    db,
    config,
    model,
    prompt: "Read-only cited news",
    now: () => time,
    id: () => `multi-${++sequence}`,
    authorize: session =>
      session === "owner"
        ? Effect.void
        : Effect.fail(newsFailure("AUTH", "Unauthorized")),
    resolveAssets: refs =>
      Effect.succeed(
        refs.map(instrument => ({
          id: `${instrument.venue}:${instrument.id}`,
          instrument,
          label: instrument.id,
          aliases: [],
        })),
      ),
    holdings: () => {
      holdingsCalls++
      return Effect.succeed({
        assets: [{
          id: "owner-secret",
          instrument: { venue: "okx", id: "OWNER-PRIVATE" },
          label: "Owner private holding",
          aliases: [],
        }] satisfies NewsAsset[],
        verifiedAt: time,
      })
    },
    fetch: async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname === "api.search.brave.com") {
        const label = url.searchParams.get("q")!
        return Response.json({
          results: [{
            url: `https://issuer.example/${encodeURIComponent(label)}`,
            title: `${label} filing`,
            description: `${label} published a filing.`,
            meta_url: { hostname: "Issuer" },
          }],
        })
      }
      const body = JSON.parse(String(init?.body))
      deliveries.push(body)
      return Response.json({
        ok: true,
        result: {
          chat: { id: Number(body.chat_id) },
          message_id: deliveries.length,
        },
      })
    },
  })
  const command = (
    user: number,
    text: string,
    type = "private",
    sender = user,
  ) =>
    Effect.runPromise(
      service.webhook(
        new Headers({
          "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
        }),
        {
          update_id: ++updateId,
          message: {
            from: { is_bot: false, id: sender },
            chat: { id: user, type },
            text,
          },
        },
      ),
    )
  const callback = (user: number, data: string) =>
    Effect.runPromise(
      service.webhook(
        new Headers({
          "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
        }),
        {
          update_id: ++updateId,
          callback_query: {
            id: `callback-${updateId}`,
            from: { is_bot: false, id: user },
            data,
            message: { chat: { id: user, type: "private" } },
          },
        },
      ),
    )
  const store = (user: number) =>
    createNewsStore(db, () => time, `telegram:${user}`)
  return {
    db,
    service,
    config,
    command,
    callback,
    store,
    contexts,
    deliveries,
    holdingsCalls: () => holdingsCalls,
    advance: () => {
      time += 60_000
    },
  }
}

test("two private users receive only their own watched-asset news without owner holdings", async () => {
  const f = fixture()
  for (const user of [43, 44]) await f.command(user, "/start")
  expect(f.store(43).view()).toMatchObject({
    paired: true,
    enabled: false,
    researchConsent: false,
  })
  await f.command(43, "/watch okx BTC-USDT")
  await f.command(44, "/watch okx ETH-USDT")
  await f.command(43, "/subscribe")
  await f.command(44, "/subscribe")
  await Effect.runPromise(f.service.tick())
  expect(f.deliveries).toHaveLength(2)
  expect(f.deliveries.find(delivery => String(delivery.chat_id) === "43")?.text)
    .toContain("BTC-USDT")
  expect(f.deliveries.find(delivery => String(delivery.chat_id) === "43")?.text)
    .not
    .toContain("ETH-USDT")
  expect(f.deliveries.find(delivery => String(delivery.chat_id) === "44")?.text)
    .toContain("ETH-USDT")
  expect(f.store(43).readItems()[0]?.assets).toEqual([{
    venue: "okx",
    id: "BTC-USDT",
  }])
  expect(f.store(44).readItems()[0]?.assets).toEqual([{
    venue: "okx",
    id: "ETH-USDT",
  }])
  expect(
    f.contexts.every(profile =>
      !profile.researchConsent && profile
        .assets
        .every(asset => asset.id !== "owner-secret")
    ),
  )
    .toBe(true)
  expect(f.holdingsCalls()).toBe(0)
  const count = f.deliveries.length
  await Effect.runPromise(f.service.tick())
  expect(f.deliveries).toHaveLength(count)
  const story = f.store(43).readItems()[0]!
  await expect(f.callback(44, `read:${story.id}`)).rejects.toBeDefined()
  await f.callback(43, `read:${story.id}`)
  expect(
    f.db.query("SELECT subscription_id FROM news_reads WHERE news_id=?").all(
      story.id,
    ),
  )
    .toEqual([{ subscription_id: "telegram:43" }])
})

test("unsubscribe, mute, exclusion and repeated start affect only the sender", async () => {
  const f = fixture()
  for (const user of [43, 44]) {
    await f.command(user, "/start")
    await f.command(user, "/watch okx BTC-USDT")
    await f.command(user, "/subscribe")
  }
  await f.command(43, "/mute 60")
  await f.command(43, "/start")
  expect(f.store(43).view()).toMatchObject({
    enabled: true,
    mutedUntil: initial + 3_600_000,
  })
  expect(f.store(44).view().mutedUntil).toBeNull()
  await f.command(43, "/exclude okx:BTC-USDT")
  expect(f.store(43).profile("settings").exclusions).toContain("okx:BTC-USDT")
  expect(f.store(44).profile("settings").exclusions).toEqual([])
  await f.command(43, "/unsubscribe")
  expect(f.store(43).view().enabled).toBe(false)
  expect(f.store(44).view().enabled).toBe(true)
  expect(f.store(44).profile("settings").assets).toHaveLength(1)
})

test("strangers cannot claim the owner's challenge, spoof private senders or access owner APIs", async () => {
  const f = fixture()
  const pairing = await Effect.runPromise(
    f.service.handle("owner", "/v1/news/subscription/pair", "POST", {}),
  ) as { code: string }
  await expect(f.command(43, `/start ${pairing.code}`)).rejects.toBeDefined()
  await f.command(42, `/start ${pairing.code}`)
  await expect(f.command(43, "/start", "group")).rejects.toBeDefined()
  await expect(f.command(43, "/start", "private", 44)).rejects.toBeDefined()
  await expect(Effect.runPromise(f.service.inbox("telegram:43")))
    .rejects
    .toBeDefined()
  expect(createNewsStore(f.db, () => initial).view()).toMatchObject({
    paired: true,
    enabled: false,
  })
})

test("a failing subscriber does not starve another subscriber's discovery", async () => {
  const f = fixture("telegram:43")
  for (const user of [43, 44]) {
    await f.command(user, "/start")
    await f.command(user, `/watch okx ${user === 43 ? "BTC-USDT" : "ETH-USDT"}`)
    await f.command(user, "/subscribe")
  }
  await Effect.runPromise(f.service.tick()).catch(() => undefined)
  expect(f.store(44).readItems()).toHaveLength(1)
  expect(f.deliveries.some(delivery => String(delivery.chat_id) === "44")).toBe(
    true,
  )
  expect(f.store(43).readItems()).toHaveLength(0)
})

test("v1 migration preserves pending and ambiguous delivery state", () => {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  db.exec(newsMigrations[0]!.sql)
  db
    .query(
      "INSERT INTO news_jobs(bucket,owner,expires_at,status) VALUES(?,?,?,?)",
    )
    .run(7, "old-worker", initial, "running")
  db
    .query(
      "INSERT OR IGNORE INTO news_subscriptions(id,chat_id,enabled,updated_at) VALUES('owner-news','42',1,?)",
    )
    .run(initial)
  for (const status of ["queued", "unknown"]) {
    const storyId = `old-${status}`
    db
      .query(
        "INSERT INTO news_items(id,subscription_id,json,fingerprint,story_key,group_key,reason,evidence_ids,discovered_at) VALUES(?,'owner-news','{}',?,?,'group','reason','[]',?)",
      )
      .run(storyId, storyId, storyId, initial)
    db
      .query(
        "INSERT INTO news_deliveries(id,subscription_id,news_id,chat_id,status,next_at,updated_at) VALUES(?,'owner-news',?,'42',?,?,?)",
      )
      .run(storyId, storyId, status, initial, initial)
  }
  for (const migration of newsMigrations.slice(1)) db.exec(migration.sql)
  expect(
    db.query("SELECT subscription_id,bucket,owner,status FROM news_jobs").all(),
  )
    .toEqual([{
      subscription_id: "owner-news",
      bucket: 7,
      owner: "old-worker",
      status: "running",
    }])
  db
    .query(
      "INSERT INTO news_jobs(subscription_id,bucket,owner,expires_at,status) VALUES(?,?,?,?,?)",
    )
    .run("telegram:43", 7, "new-worker", initial, "running")
  expect(db.query("SELECT COUNT(*) AS n FROM news_jobs").get()).toEqual({
    n: 2,
  })
  expect(db.query("SELECT status FROM news_deliveries ORDER BY status").all())
    .toEqual([{ status: "queued" }, { status: "unknown" }])
})

test("public subscriptions need no configured owner but always require webhook authentication", async () => {
  const f = fixture()
  f.config.telegramOwnerId = ""
  expect(
    await Effect.runPromise(
      f.service.handle("owner", "/v1/news/readiness", "GET", {}),
    ),
  )
    .toMatchObject({
      scheduler: true,
      search: true,
      sources: true,
      telegram: true,
      missing: [],
      lastFailure: null,
    })
  await f.command(43, "/start")
  await f.command(43, "/watch okx BTC-USDT")
  await f.command(43, "/subscribe")
  expect(f.store(43).view().enabled).toBe(true)
  await f.command(43, "/unwatch okx BTC-USDT")
  expect(f.store(43).profile("settings").assets).toEqual([])
  f.config.telegramWebhookSecret = ""
  await expect(f.command(44, "/start")).rejects.toBeDefined()
})
