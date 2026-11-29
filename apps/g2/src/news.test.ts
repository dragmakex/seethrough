import { describe, expect, test } from "bun:test"
import type {
  NewsInterestProfile,
  NewsSubscription,
} from "../../../packages/contracts/src/news-profile"
import { G2Api } from "./api"
import { validateFrame } from "./display"
import {
  explicitNewsPreferences,
  type NewsPage,
  newsSettingsView,
  type NewsSnapshot,
  performNewsOperation,
} from "./news"

const subscription: NewsSubscription = {
  id: "owner-news",
  paired: true,
  enabled: false,
  researchConsent: false,
  mutedUntil: null,
  quietHours: null,
  consentVersion: 0,
  updatedAt: 0,
}
const asset = {
  id: "okx:BTC-USDT",
  instrument: { venue: "okx", id: "BTC-USDT" },
  label: "Bitcoin",
  aliases: ["BTC"],
}
const profile: NewsInterestProfile = {
  subscriptionId: "owner-news",
  version: 0,
  researchConsent: false,
  holdingsVerifiedAt: null,
  holdingsStale: true,
  assets: [asset],
  watchlist: [asset.instrument],
  interests: [],
  exclusions: [],
  updatedAt: 0,
}
const snapshot: NewsSnapshot = { subscription, profile }

function page(extra: Partial<NewsPage> = {}): NewsPage {
  return {
    kind: "newsSettings",
    data: snapshot,
    section: "home",
    offset: 0,
    part: 0,
    ...extra,
  }
}

function apiHarness() {
  const values = new Map<string, string>([[
    "see-through.session",
    "test-session",
  ]])
  const storage: Storage = {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    removeItem: key => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
  const writes: { path: string; body: unknown }[] = []
  let currentSubscription = subscription
  let currentProfile = profile
  const fetcher =
    (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      if (init?.method === "PUT") {
        const body: unknown = JSON.parse(String(init.body))
        writes.push({ path, body })
        if (path.endsWith("subscription")) {
          currentSubscription = { ...currentSubscription, ...body as object }
        } else currentProfile = { ...currentProfile, ...body as object }
      }
      return Response.json(
        path.endsWith("subscription") ? currentSubscription : currentProfile,
      )
    }) as typeof fetch
  return {
    api: new G2Api("https://backend.test", storage, () => {}, fetcher),
    writes,
  }
}

describe("native independent news consent", () => {
  test("delivery and inference each require reading terms before a default-NO final choice", () => {
    for (const op of ["enable", "inferenceOn"] as const) {
      let current = page({ section: "confirm", operation: { op } })
      let view = newsSettingsView(current)
      for (
        let count = 0;
        count < 10 && view
            .actions[0]
            ?.kind === "page" && view.frame.choices[0] === "Read next";
        count++
      ) {
        validateFrame(view.frame)
        expect(view.actions.some(action => action.kind === "newsAction")).toBe(
          false,
        )
        const next = view.actions[0]
        if (next?.kind !== "page" || next.page.kind !== "newsSettings") {
          throw new Error("Expected next consent page")
        }
        current = next.page
        view = newsSettingsView(current)
      }
      validateFrame(view.frame)
      expect(view.frame.choices).toEqual(["NO - return", "YES - apply"])
      expect(view.actions[0]?.kind).toBe("page")
      expect(view.actions[1]).toEqual({ kind: "newsAction", operation: { op } })
    }
  })

  test("delivery enable never grants inference and inference enable never starts delivery", async () => {
    const delivery = apiHarness()
    await performNewsOperation(delivery.api, { op: "enable" }, () => {})
    expect(delivery.writes).toEqual([{
      path: "/v1/news/subscription",
      body: {
        enabled: true,
        researchConsent: false,
        mutedUntil: null,
        quietHours: null,
      },
    }])
    const inference = apiHarness()
    await performNewsOperation(inference.api, { op: "inferenceOn" }, () => {})
    expect(inference.writes).toEqual([{
      path: "/v1/news/subscription",
      body: {
        enabled: false,
        researchConsent: true,
        mutedUntil: null,
        quietHours: null,
      },
    }])
  })

  test("loading settings does not opt in or write any preference", async () => {
    const harness = apiHarness()
    const result = await performNewsOperation(
      harness.api,
      { op: "load" },
      () => {},
    )
    expect(result.kind).toBe("newsSettings")
    expect(harness.writes).toEqual([])
  })
})

test("explicit preference writes preserve exclusions and never promote inferred interests", () => {
  const interest = {
    topicId: "bitcoin-news",
    assetIds: [asset.id],
    reason: "Owner followed",
    evidenceIds: [],
    lastObservedAt: 0,
    expiresAt: null,
  }
  const preferences = explicitNewsPreferences({
    ...profile,
    exclusions: ["excluded-topic"],
    interests: [{ ...interest, origin: "explicit" }, {
      ...interest,
      topicId: "research-topic",
      origin: "research",
    }],
  })
  expect(preferences.interests).toEqual([{
    topicId: "bitcoin-news",
    assetIds: [asset.id],
    reason: "Owner followed",
  }])
  expect(preferences.exclusions).toEqual(["excluded-topic"])
  expect(preferences.watchlist).toEqual([asset.instrument])
})

test("excluded watchlist entries remain inspectable and removable without fabricating an asset", () => {
  const data = {
    ...snapshot,
    profile: { ...profile, assets: [], exclusions: [asset.id] },
  }
  const view = newsSettingsView(page({ data, section: "watchlist" }))
  const selected = view.actions[0]
  if (selected?.kind !== "page" || selected.page.kind !== "newsSettings") {
    throw new Error("Expected watchlist detail")
  }
  const remove = newsSettingsView(selected.page).actions[0]
  if (remove?.kind !== "page" || remove.page.kind !== "newsSettings") {
    throw new Error("Expected removal consent")
  }
  expect(remove.page.operation).toEqual({
    op: "unwatch",
    instrument: asset.instrument,
  })
  expect(newsSettingsView(remove.page).frame.choices[0]).toBe("Read next")
})

test("all native news settings and quiet-hour pagination fit the glanceable display budget", () => {
  for (
    const section of [
      "home",
      "assets",
      "watchlist",
      "watchItem",
      "interests",
      "exclusions",
      "asset",
      "interest",
      "quiet",
    ] as const
  ) {
    for (const offset of [0, 3, 6, 9, 12, 15]) {
      validateFrame(
        newsSettingsView(page({
          section,
          offset,
          asset,
          instrument: asset.instrument,
        }))
          .frame,
      )
    }
  }
})

test("watching a native full instrument sends only its canonical identity", async () => {
  const harness = apiHarness()
  const instrument = {
    venue: "okx",
    id: "ETH-USDT",
    symbol: "ETH-USDT",
    priceCurrency: "USDT",
  }
  await performNewsOperation(harness.api, { op: "watch", instrument }, () => {})
  expect(harness.writes).toEqual([{
    path: "/v1/news/interests",
    body: {
      watchlist: [asset.instrument, { venue: "okx", id: "ETH-USDT" }],
      interests: [],
      exclusions: [],
    },
  }])
})
