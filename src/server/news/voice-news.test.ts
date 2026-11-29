/** @effect-diagnostics asyncFunction:skip-file */
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import type {
  NewsAsset,
  NewsVoiceAction,
} from "../../../packages/contracts/src/news-profile"
import { newsFailure } from "./policy"
import {
  createNews,
  type NewsConfig,
  newsMigrations,
  type NewsService,
} from "./service"
import { createNewsStore, type NewsStore } from "./store"

const databases: Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
const asset: NewsAsset = {
  id: "okx:BTC",
  instrument: { venue: "okx", id: "BTC-USDT" },
  label: "Bitcoin",
  aliases: ["BTC"],
}
const prefix = "AbCdEf0123456789_-aBcD"
const config: NewsConfig = {
  cronToken: "cron",
  braveKey: "",
  sourceHosts: [],
  telegramToken: "token",
  telegramWebhookSecret: "secret",
  telegramOwnerId: "",
  telegramBotUsername: "see_through_bot",
  personalAccount: true,
  pairingPrefix: prefix,
}
const action = (
  kind: NewsVoiceAction["action"],
  instruments: NewsVoiceAction["instruments"] = [],
  minutes: number | null = null,
): NewsVoiceAction => ({ action: kind, instruments, minutes })
interface VoiceNewsFixture {
  db: Database
  service: NewsService
  store: NewsStore
  advance: (ms: number) => void
  send: (sender: number, text: string, type?: string) => Promise<{ ok: true }>
  callback: (sender: number) => Promise<{ ok: true }>
}
function fixture(personal = true): VoiceNewsFixture {
  const db = new Database(":memory:", { strict: true })
  databases.push(db)
  db.exec("PRAGMA foreign_keys=ON")
  for (const migration of newsMigrations) db.exec(migration.sql)
  let now = 1_800_000_000_000, update = 0
  const service = createNews({
    db,
    config: personal
      ? config
      : { ...config, personalAccount: false, telegramOwnerId: "42" },
    model: { complete: () => Effect.die("No model calls in voice settings") },
    prompt: "News only",
    authorize: sessionId =>
      sessionId === "owner"
        ? Effect.void
        : Effect.fail(newsFailure("AUTH", "Unauthorized")),
    resolveAssets: refs =>
      refs.every(ref =>
          ref.venue === asset.instrument.venue && ref.id === asset.instrument.id
        )
        ? Effect.succeed(refs.length ? [asset] : [])
        : Effect.fail(newsFailure("NEWS_SCOPE", "Unknown asset")),
    holdings: () => Effect.succeed({ assets: [asset], verifiedAt: now }),
    now: () => now,
    fetch: async () => {
      throw new Error("Voice settings must not call trading or network APIs")
    },
  })
  const headers = new Headers({
    "x-telegram-bot-api-secret-token": config.telegramWebhookSecret,
  })
  return {
    db,
    service,
    store: createNewsStore(db, () => now),
    advance: (ms: number) => {
      now += ms
    },
    send: (sender: number, text: string, type = "private") =>
      Effect.runPromise(service.webhook(headers, {
        update_id: ++update,
        message: {
          from: { id: sender, is_bot: false },
          chat: { id: sender, type },
          text,
        },
      })),
    callback: (sender: number) =>
      Effect.runPromise(service.webhook(headers, {
        update_id: ++update,
        callback_query: {
          id: "callback",
          from: { id: sender, is_bot: false },
          data: "mute:60",
          message: { chat: { id: sender, type: "private" } },
        },
      })),
  }
}

async function link(f: VoiceNewsFixture, sender = 73) {
  const result = await Effect.runPromise(
    f.service.voice("owner", action("pair"), "Link Telegram"),
  )
  if (result.kind !== "telegram_pairing") {
    throw new Error("Expected phone handoff")
  }
  const payload = new URL(result.url).searchParams.get("start")!
  await f.send(sender, `/start ${payload}`)
  return payload
}

describe("voice news consent and phone handoff", () => {
  test("a model flag or ambiguous yes cannot grant delivery or research consent", async () => {
    const f = fixture()
    for (
      const text of [
        "yes",
        "what would subscribing do",
        "maybe subscribe to news",
        "do not subscribe to news",
      ]
    ) {
      const result = await Effect.runPromise(
        f.service.voice("owner", action("subscribe"), text),
      )
      expect(result.kind).toBe("question")
    }
    const result = await Effect.runPromise(
      f.service.voice("owner", action("research_on"), "yes"),
    )
    expect(result.kind).toBe("question")
    expect(f.store.view()).toMatchObject({
      paired: false,
      enabled: false,
      researchConsent: false,
    })
    expect(f.store.subscription().challenge_hash).toBeNull()
  })
  test("explicit asset subscription preserves verified interests but handoff never enables delivery", async () => {
    const f = fixture()
    const utterance = "Subscribe me to Bitcoin news on Telegram"
    const result = await Effect.runPromise(
      f.service.voice(
        "owner",
        action("subscribe", [asset.instrument]),
        utterance,
      ),
    )
    expect(result.kind).toBe("telegram_pairing")
    if (result.kind !== "telegram_pairing") throw new Error("Expected handoff")
    expect(result.expiresAt).toBe(1_800_000_300_000)
    expect(result.text).toContain("say subscribe")
    const payload = new URL(result.url).searchParams.get("start")!
    expect(payload.slice(0, 23)).toBe(`${prefix}_`)
    expect(payload.slice(23)).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(f.store.view()).toMatchObject({
      paired: false,
      enabled: false,
      researchConsent: false,
    })
    expect(f.store.profile("settings").watchlist).toEqual([asset.instrument])
    await f.send(73, `/start ${payload}`)
    expect(await Effect.runPromise(f.service.linkedChatId())).toBe("73")
    expect(f.store.view()).toMatchObject({
      paired: true,
      enabled: false,
      researchConsent: false,
    })
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("subscribe"),
        "Subscribe to what you think I like",
      ),
    )
    expect(f.store.view()).toMatchObject({
      enabled: true,
      researchConsent: false,
    })
    expect(f.store.all("SELECT * FROM news_evidence")).toHaveLength(0)
    expect(JSON.stringify(f.store.profile("settings"))).not.toContain(utterance)
  })
  test("research personalization requires active delivery or explicit combined consent, never a yes", async () => {
    const f = fixture()
    await link(f)
    const phrase = "Personalize my news using my research"
    expect(
      (await Effect.runPromise(f
        .service
        .voice("owner", action("research_on"), phrase)))
        .kind,
    )
      .toBe("question")
    expect(f.store.view()).toMatchObject({
      enabled: false,
      researchConsent: false,
    })
    await Effect.runPromise(
      f.service.voice("owner", action("subscribe"), "Subscribe me to news"),
    )
    expect(
      (await Effect.runPromise(f
        .service
        .voice("owner", action("research_on"), "yes")))
        .kind,
    )
      .toBe("question")
    expect(f.store.view().researchConsent).toBe(false)
    await Effect.runPromise(
      f.service.voice("owner", action("research_on"), phrase),
    )
    expect(f.store.view()).toMatchObject({
      enabled: true,
      researchConsent: true,
    })
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("research_off"),
        "Stop using my research",
      ),
    )
    expect(f.store.view().researchConsent).toBe(false)
    await Effect.runPromise(
      f.service.voice("owner", action("unsubscribe"), "Unsubscribe from news"),
    )
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("research_on"),
        "Subscribe me to news and use my research to personalize it",
      ),
    )
    expect(f.store.view()).toMatchObject({
      enabled: true,
      researchConsent: true,
    })
    expect(f.store.all("SELECT * FROM news_evidence")).toHaveLength(0)
  })
  test("bound settings support watch, mute, unwatch and reset with typed validation and authorization", async () => {
    const f = fixture()
    await link(f)
    await Effect.runPromise(
      f.service.voice("owner", action("subscribe"), "Subscribe to news"),
    )
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("watch", [asset.instrument]),
        "Watch Bitcoin news",
      ),
    )
    expect(f.store.profile("settings").watchlist).toEqual([asset.instrument])
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("mute", [], 30),
        "Mute news for thirty minutes",
      ),
    )
    expect(f.store.view().mutedUntil).toBe(1_800_001_800_000)
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("unwatch", [asset.instrument]),
        "Unwatch Bitcoin",
      ),
    )
    expect(f.store.profile("settings").watchlist).toEqual([])
    await Effect.runPromise(
      f.service.voice(
        "owner",
        action("watch", [asset.instrument]),
        "Watch Bitcoin",
      ),
    )
    await Effect.runPromise(
      f.service.voice("owner", action("reset"), "Reset news interests"),
    )
    expect(f.store.profile("settings").watchlist).toEqual([])
    await expect(
      Effect.runPromise(f
        .service
        .voice("stranger", action("subscribe"), "Subscribe to news")),
    )
      .rejects
      .toBeDefined()
    await expect(
      Effect.runPromise(f
        .service
        .voice("owner", action("mute", [], 43201), "Mute news")),
    )
      .rejects
      .toBeDefined()
    await expect(
      Effect.runPromise(f
        .service
        .voice(
          "owner",
          { ...action("subscribe"), confirmed: true } as NewsVoiceAction,
          "Subscribe to news",
        )),
    )
      .rejects
      .toBeDefined()
  })
})

describe("personal private Telegram ownership", () => {
  test("only the exact live prefixed challenge links an unknown private sender and it cannot transfer", async () => {
    const f = fixture()
    await expect(f.send(73, "/start")).rejects.toBeDefined()
    const result = await Effect.runPromise(
      f.service.voice("owner", action("pair"), "Link Telegram"),
    )
    if (result.kind !== "telegram_pairing") throw new Error("Expected handoff")
    const payload = new URL(result.url).searchParams.get("start")!
    await expect(f.send(73, `/start ${payload.slice(23)}`))
      .rejects
      .toBeDefined()
    await expect(f.send(73, `/start X${payload.slice(1)}`))
      .rejects
      .toBeDefined()
    await expect(f.send(73, `/start ${payload}`, "group")).rejects.toBeDefined()
    expect(await Effect.runPromise(f.service.linkedChatId())).toBeNull()
    await f.send(73, `/start ${payload}`)
    expect(await Effect.runPromise(f.service.linkedChatId())).toBe("73")
    expect(f.store.view().enabled).toBe(false)
    await expect(f.send(73, `/start ${payload}`)).rejects.toBeDefined()
    await expect(f.send(74, `/start ${payload}`)).rejects.toBeDefined()
    await expect(f.send(74, "/start")).rejects.toBeDefined()
    await expect(f.send(74, "/subscribe")).rejects.toBeDefined()
    await expect(f.callback(74)).rejects.toBeDefined()
    await f.send(73, "/subscribe")
    expect(f.store.view().enabled).toBe(true)
    expect(f.store.all("SELECT id FROM news_subscriptions")).toEqual([{
      id: "owner-news",
    }])
    await expect(
      Effect.runPromise(f
        .service
        .handle("owner", "/v1/news/subscription/pair", "POST", {})),
    )
      .rejects
      .toBeDefined()
  })
  test("expired challenges cannot bind, and unauthorized G2 calls cannot alter the tenant", async () => {
    const f = fixture()
    const result = await Effect.runPromise(
      f.service.voice("owner", action("pair"), "Link Telegram"),
    )
    if (result.kind !== "telegram_pairing") throw new Error("Expected handoff")
    f.advance(300_000)
    await expect(
      f.send(73, `/start ${new URL(result.url).searchParams.get("start")}`),
    )
      .rejects
      .toBeDefined()
    expect(await Effect.runPromise(f.service.linkedChatId())).toBeNull()
    await expect(
      Effect.runPromise(f
        .service
        .handle("stranger", "/v1/news/subscription", "PUT", {
          enabled: true,
          researchConsent: true,
          mutedUntil: null,
          quietHours: null,
        })),
    )
      .rejects
      .toBeDefined()
    expect(f.store.view()).toMatchObject({
      paired: false,
      enabled: false,
      researchConsent: false,
    })
  })
})

test("root detach revokes only matching direct-feed scope and preserves UNKNOWN delivery outcomes", async () => {
  const f = fixture(false)
  await f.send(42, "/start")
  await f.send(42, "/subscribe")
  await f.send(73, "/start")
  await f.send(73, "/subscribe")
  for (const scope of ["owner-news", "telegram:73"]) {
    f.store.run(
      "UPDATE news_subscriptions SET research_consent=1 WHERE id=?",
      scope,
    )
    f.store.run(
      "INSERT INTO news_interests(subscription_id,topic_id,origin,json) VALUES (?,?,'research','{}')",
      scope,
      `${scope}:topic`,
    )
    f.store.run(
      "INSERT INTO news_evidence(id,subscription_id,topic_id,asset_ids,observed_at,expires_at) VALUES (?,?,?,'[]',0,1)",
      `${scope}:evidence`,
      scope,
      `${scope}:topic`,
    )
    for (const status of ["queued", "unknown"]) {
      const id = `${scope}:${status}`
      f.store.run(
        "INSERT INTO news_items(id,subscription_id,json,fingerprint,story_key,group_key,reason,evidence_ids,discovered_at) VALUES (?,?,'{}',?,?,?,'reason','[]',0)",
        id,
        scope,
        id,
        id,
        id,
      )
      f.store.run(
        "INSERT INTO news_deliveries(id,subscription_id,news_id,chat_id,status,next_at,updated_at) VALUES (?,?,?,?,?,0,0)",
        id,
        scope,
        id,
        scope === "owner-news" ? "42" : "73",
        status,
      )
    }
  }
  await expect(Effect.runPromise(f.service.detachTelegram("not-a-private-id")))
    .rejects
    .toBeDefined()
  expect(f.store.view().enabled).toBe(true)
  await Effect.runPromise(f.service.detachTelegram("999"))
  expect(f.store.view().enabled).toBe(true)
  await Effect.runPromise(f.service.detachTelegram("42"))
  expect(f.store.view()).toMatchObject({
    enabled: false,
    researchConsent: false,
    paired: false,
  })
  expect(
    f.store.all<{ status: string }>(
      "SELECT status FROM news_deliveries WHERE subscription_id='owner-news'",
    ),
  )
    .toEqual([{ status: "unknown" }])
  expect(
    f.store.all(
      "SELECT * FROM news_interests WHERE subscription_id='owner-news'",
    ),
  )
    .toHaveLength(0)
  expect(
    f.store.all(
      "SELECT * FROM news_evidence WHERE subscription_id='owner-news'",
    ),
  )
    .toHaveLength(0)
  expect(
    f.store.get<{ enabled: number; research_consent: number; chat_id: string }>(
      "SELECT enabled,research_consent,chat_id FROM news_subscriptions WHERE id='telegram:73'",
    ),
  )
    .toEqual({ enabled: 1, research_consent: 1, chat_id: "73" })
  expect(
    f.store.all<{ status: string }>(
      "SELECT status FROM news_deliveries WHERE subscription_id='telegram:73'",
    ),
  )
    .toHaveLength(2)
  expect(
    f.store.all(
      "SELECT * FROM news_interests WHERE subscription_id='telegram:73'",
    ),
  )
    .toHaveLength(1)
  expect(
    f.store.all(
      "SELECT * FROM news_evidence WHERE subscription_id='telegram:73'",
    ),
  )
    .toHaveLength(1)
  await Effect.runPromise(f.service.detachTelegram("42"))
  expect(
    f.store.all(
      "SELECT status FROM news_deliveries WHERE subscription_id='owner-news'",
    ),
  )
    .toEqual([{ status: "unknown" }])
})
