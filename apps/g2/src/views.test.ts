import { expect, test } from "bun:test"
import type { PlatformState } from "../../../packages/contracts/src/platform"
import type { Presentation } from "../../../packages/contracts/src/research"
import { nativeView, pages, reviewTerms, type ViewContext } from "./views"

const logo = { bytes: new Uint8Array([0]), width: 24, height: 24 }
const context = (overrides: Partial<ViewContext> = {}): ViewContext => ({
  state: null,
  venue: "okx",
  connected: true,
  paired: true,
  logo,
  now: 1_800_000_000_000,
  reviewPending: false,
  readIds: new Set<string>(),
  chart: () => ({ bytes: new Uint8Array([0]), width: 288, height: 144 }),
  ...overrides,
})
const instrument = {
  venue: "okx",
  id: "BTC-USD-261225-60000-C",
  symbol: "BTC-USD-261225-60000-C",
  name: "BTC option",
  kind: "option" as const,
  quantityUnit: "contract" as const,
  priceCurrency: "USDT",
  settlementCurrency: "BTC",
  tickSize: "0.0001",
  lotSize: "1",
  minQuantity: "1",
  contractValue: "0.01",
  contractValueCurrency: "BTC",
  option: {
    underlying: "BTC-USD",
    expiry: "2026-12-25",
    strike: "60000",
    right: "call" as const,
  },
  orderTypes: ["limit" as const],
}
const quote = {
  instrument: { venue: "okx", id: "BTC-USD-261225-60000-C" },
  bid: "0.0019",
  ask: "0.002",
  last: "0.002",
  currency: "USDT",
  mode: "live" as const,
  sourceAt: 1,
  receivedAt: 2,
  marketOpen: null,
}

test("a clarification offers spoken answers on both microphones before Back", () => {
  const view = nativeView({
    kind: "message",
    title: "Please clarify",
    text: "Which exact listing do you mean? BTC-EUR, BTC-USDC",
    part: 0,
    reply: true,
  }, context())
  expect(view.actions).toEqual([{ kind: "speak" }, { kind: "speakPhone" }, {
    kind: "back",
  }])
})

test("summary renders bounded model narrative plus hydrated facts and citations", () => {
  const presentation: Presentation = {
    kind: "summary",
    requestId: "r1",
    headline: "BTC spot eased overnight",
    body: "BTC spot eased overnight while volume concentrated in USDT pairs.",
    facts: [{
      id: "f1",
      label: "BTC-USDT volume",
      value: "150000",
      unit: "USDT",
      resultId: "res-1",
    }],
    sources: [{
      id: "s1",
      url: "https://www.sec.gov/press/btc",
      publisher: "SEC",
      publishedAt: null,
      retrievedAt: 10,
    }],
    datasets: [],
  }
  const view = nativeView(
    { kind: "presentation", presentation, part: 0 },
    context(),
  )
  expect(view.frame.title).toContain("Research summary")
  expect(view.frame.body).toContain("BTC spot eased overnight")
  expect(view.frame.body).toContain("BTC-USDT volume: 150000 USDT")
  expect(view.actions.some(action => action.kind === "speak")).toBe(true)
})

test("chart page keeps the requested-versus-actual range and a real graph image", () => {
  const presentation: Presentation = {
    kind: "chart",
    requestId: "r2",
    requestedRange: "1m",
    dataset: {
      instrument,
      currency: "USDT",
      range: "1m",
      interval: "1d",
      timezone: "UTC",
      session: "24/7",
      volumeUnit: "contract",
      adjustment: "none",
      mode: "live",
      sourceAt: 1_800_000_000_000,
      receivedAt: 1_800_000_000_000,
      partial: false,
      bars: [{
        at: 1_800_000_000_000 - 86_400_000,
        open: "0.0019",
        high: "0.0021",
        low: "0.0018",
        close: "0.002",
        volume: "10",
      }],
    },
    gaps: [],
  }
  const view = nativeView(
    { kind: "presentation", presentation, part: 0 },
    context(),
  )
  expect(view.frame.image).toBeDefined()
  const metadata = view.actions.findIndex(action => action.kind === "page")
  expect(metadata).toBeGreaterThanOrEqual(0)
  if (metadata >= 0 && view.actions[metadata]!.kind === "page") {
    const page = view.actions[metadata] as {
      kind: "page"
      page: { kind: "message"; text: string }
    }
    expect(page.page.text).toContain("Requested 1m; actual 1m")
  }
})

test("ranking detail surfaces the connector-supplied reason, not model narrative", () => {
  const presentation: Presentation = {
    kind: "ranking",
    requestId: "r3",
    dataset: {
      venue: "okx",
      kind: "option",
      metric: "volume",
      window: "24h",
      universe: "OPTION family=BTC-USD expiry=2026-12-25",
      mode: "live",
      sourceAt: 10,
      receivedAt: 20,
      items: [{
        instrument,
        value: "12.5",
        unit: "contract",
        reason: "24h volume 12.5 contracts",
        quote,
        volume: "12.5",
        openInterest: "900",
        greeks: null,
      }],
    },
  }
  const view = nativeView(
    { kind: "presentation", presentation, part: 0 },
    context(),
  )
  const listChoice = view.frame.choices[0]!
  expect(listChoice).toContain("BTC-USD-261225-60000-C")
  expect(listChoice).toContain("12.5")
})

test("review shows NO first, expires honestly, and receipts keep broker identifiers", () => {
  const order = {
    instrument,
    accountId: "demo-owner",
    side: "buy" as const,
    quantity: "1",
    orderType: "limit" as const,
    limitPrice: "0.002",
    timeInForce: "GTC" as const,
    closeOnly: false,
  }
  const review = {
    id: "rev-1",
    token: "token",
    ticketHash: "hash",
    createdAt: 0,
    expiresAt: context().now + 25_000,
    venue: "okx",
    accountSuffix: "wner",
    environment: "demo" as const,
    kind: "place" as const,
    order,
    cancel: null,
    preview: {
      order,
      quote,
      maximumOutlay: { amount: "0.00002", currency: "BTC" },
      projectedQuantity: "1",
      warnings: [],
    },
    warnings: [],
    defaultChoice: "NO" as const,
  }
  const finalPart = pages(reviewTerms(review), 145).length
  const live = nativeView(
    { kind: "review", review, part: finalPart },
    context(),
  )
  expect(live.frame.choices[0]!.startsWith("NO")).toBe(true)
  expect(live.frame.choices[1]!.startsWith("YES")).toBe(true)
  expect(live.frame.title).toContain("25s")
  const expired = nativeView({
    kind: "review",
    review: { ...review, expiresAt: context().now - 1 },
    part: 0,
  }, context())
  expect(expired.frame.title).toBe("Review expired")
  expect(expired.frame.choices).toEqual(["Discard"])
  const receipt = {
    id: "op-1",
    review,
    state: {
      venue: "okx",
      accountId: "demo-owner",
      instrument: { venue: "okx", id: instrument.id },
      clientOrderId: "suiteS1",
      venueOrderId: "42",
      status: "working" as const,
      requestedQuantity: "1",
      filledQuantity: "0",
      remainingQuantity: "1",
      averageFillPrice: null,
      updatedAt: 5,
      reason: "Acknowledged",
    },
    createdAt: 1,
    updatedAt: 5,
    before: null,
    after: null,
  }
  const receiptView = nativeView(
    { kind: "receipt", receipt, part: 0 },
    context(),
  )
  expect(receiptView.frame.body).toContain("working")
  expect(receiptView.frame.body).toContain("Broker 42")
  expect(reviewTerms(review)).toContain("LIMIT 0.002 USDT")
})

test("news list marks unread stories for this device", () => {
  const state = {
    seq: 1,
    serverAt: 1,
    venues: [],
    accounts: [],
    positions: [],
    orders: [],
    review: null,
    receipt: null,
    presentation: null,
    news: [{
      id: "story-1",
      assets: [{ venue: "okx", id: "BTC-USD" }],
      headline: "Issuer filing published",
      summary: "The issuer published a filing.",
      sources: [{
        id: "s1",
        url: "https://www.sec.gov/a",
        publisher: "SEC",
        publishedAt: null,
        retrievedAt: 1,
      }],
      discoveredAt: 1,
    }],
    alerts: [],
    readiness: [],
  } as unknown as PlatformState
  const unread = nativeView({ kind: "news", offset: 0 }, context({ state }))
  expect(unread.frame.choices[1]).toBe("• Issuer filing published")
  const read = nativeView(
    { kind: "news", offset: 0 },
    context({ state, readIds: new Set(["story-1"]) }),
  )
  expect(read.frame.choices[1]).toBe("Issuer filing published")
})

test("home has exactly two speech actions with no venue or account menu", () => {
  for (const offset of [0, 3, 9]) {
    const view = nativeView({ kind: "session", offset }, context({ venue: "" }))
    expect(view.frame.choices).toEqual(["Speak", "Speak (phone mic)"])
    expect(view.actions).toEqual([{ kind: "speak" }, { kind: "speakPhone" }])
  }
})

test("unpaired glasses explain phone setup without dead speech controls", () => {
  const view = nativeView(
    { kind: "session", offset: 0 },
    context({ paired: false }),
  )
  expect(view.frame.title).toBe("Phone setup required")
  expect(view.frame.body).toContain("your own OKX demo account")
  expect(view.frame.choices).toEqual(["Back"])
})

test("listening exposes stop and cancel while processing exposes only cancel", () => {
  const listening = nativeView({
    kind: "voice",
    phase: "listening",
    transcript: "",
  }, context())
  expect(listening.frame.choices).toEqual(["Stop", "Cancel"])
  expect(listening.actions).toEqual([{ kind: "stopVoice" }, { kind: "back" }])
  const thinking = nativeView({
    kind: "voice",
    phase: "thinking",
    transcript: "Show news",
  }, context())
  expect(thinking.frame.choices).toEqual(["Cancel"])
  expect(thinking.actions).toEqual([{ kind: "back" }])
})
