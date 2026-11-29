import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Schema from "effect/Schema"
import {
  AdapterError,
  Decimal,
  Instrument,
  Intent,
  OrderState,
  QuantityIntent,
} from "./broker"
import {
  DiscoveryData,
  HistoryData,
  MarketDataCapabilities,
  PresentationSelection,
} from "./research"
import {
  NewsItem,
  NewsSelection,
  TelegramChatId,
  TelegramUserId,
} from "./telegram"

const strict = { onExcessProperty: "error" } as const

describe("broker wire boundaries", () => {
  test("keeps exact fractional money text and signed PnL", () => {
    expect(Schema.decodeUnknownSync(Decimal)("0.000000000000000001")).toBe(
      "0.000000000000000001",
    )
    expect(Schema.decodeUnknownSync(Decimal)("-123.4500")).toBe("-123.4500")
    for (const bad of ["NaN", "Infinity", "1e-8", "01", " 1", 0.5]) {
      expect(() => Schema.decodeUnknownSync(Decimal)(bad)).toThrow()
    }
  })
  test("rejects zero or negative orders and fractions above the whole position", () => {
    for (const value of ["0", "-1", "1.001", "NaN"]) {
      expect(() =>
        Schema.decodeUnknownSync(QuantityIntent)({
          kind: "position_fraction",
          value,
        })
      )
        .toThrow()
    }
    expect(
      Schema.decodeUnknownSync(QuantityIntent)({
        kind: "position_fraction",
        value: "0.25",
      }),
    )
      .toEqual({ kind: "position_fraction", value: "0.25" })
    for (const value of ["0", "-1"]) {
      expect(() =>
        Schema.decodeUnknownSync(QuantityIntent)({ kind: "units", value })
      )
        .toThrow()
    }
  })
  test("does not let model fields smuggle immediate execution through a cancel intent", () => {
    const intent: typeof Intent.Type = {
      kind: "cancel",
      instrument: { venue: "okx", id: "BTC-USDT" },
      venueOrderId: "17",
    }
    expect(Schema.decodeUnknownSync(Intent)(intent)).toEqual(intent)
    expect(() =>
      Schema.decodeUnknownSync(Intent)({ ...intent, confirmed: true }, strict)
    )
      .toThrow()
    expect(() =>
      Schema.decodeUnknownSync(Intent)({
        ...intent,
        instrument: { ...intent.instrument, accountId: "another-owner" },
      }, strict)
    )
      .toThrow()
  })
  test("preserves partial-fill facts on a canceled remainder and unknown status", () => {
    const partial = {
      venue: "okx",
      accountId: "fixture",
      instrument: { venue: "okx", id: "BTC-USDT" },
      clientOrderId: "fixture-1",
      venueOrderId: "17",
      status: "canceled",
      requestedQuantity: "2",
      filledQuantity: "1",
      remainingQuantity: "1",
      averageFillPrice: { amount: "4.25", currency: "USD" },
      updatedAt: 1,
      reason: null,
    }
    expect(Schema.decodeUnknownSync(OrderState)(partial)).toMatchObject({
      filledQuantity: "1",
      status: "canceled",
      averageFillPrice: { amount: "4.25" },
    })
    expect(
      Schema.decodeUnknownSync(OrderState)({
        ...partial,
        status: "unknown",
        averageFillPrice: null,
      }),
    )
      .toMatchObject({ status: "unknown", averageFillPrice: null })
  })

  test("option identity keeps symbol, contract terms and real multiplier/currencies apart", () => {
    const option: typeof Instrument.Type = {
      venue: "okx",
      id: "BTC-USD-260619-100000-C",
      symbol: "BTC-USD-260619-100000-C",
      name: "BTC Jun 26 100000 Call",
      kind: "option",
      quantityUnit: "contract",
      priceCurrency: "BTC",
      settlementCurrency: "BTC",
      tickSize: "0.0005",
      lotSize: "1",
      minQuantity: "1",
      contractValue: "0.01",
      contractValueCurrency: "BTC",
      option: {
        underlying: "BTC-USD",
        expiry: "2026-06-19",
        strike: "100000",
        right: "call",
      },
      orderTypes: ["limit", "market"],
    }
    expect(Schema.decodeUnknownSync(Instrument)(option)).toMatchObject({
      contractValue: "0.01",
      option: { strike: "100000" },
    })
    expect(option.symbol !== option.option?.underlying).toBe(true)
    const terms = option.option
    if (!terms) throw new Error("fixture option terms are required")
    // Non-100 multiplier and non-USD settlement must survive; a symbol alone never identifies the contract.
    const okxOption: typeof Instrument.Type = {
      ...option,
      venue: "okx",
      id: "BTC-USD-261128-48000-C",
      symbol: "BTC-USD-261128-48000-C",
      name: "BTC option",
      priceCurrency: "BTC",
      settlementCurrency: "BTC",
      contractValue: "0.01",
      orderTypes: ["limit"],
      option: {
        underlying: "BTC-USD",
        expiry: "2026-11-28",
        strike: "48000",
        right: "call",
      },
    }
    expect(Schema.decodeUnknownSync(Instrument)(okxOption)).toMatchObject({
      priceCurrency: "BTC",
      contractValue: "0.01",
    })
    for (
      const invalid of [
        { ...option, contractValue: "0" },
        { ...option, tickSize: "-0.01" },
        { ...option, option: { ...terms, strike: "0" } },
        {
          ...option,
          option: { ...terms, right: "straddle" as "call" | "put" },
        },
        { ...option, option: { ...terms, expiry: "2026-6-19" } },
        { ...option, lotSize: "0" },
      ]
    ) expect(() => Schema.decodeUnknownSync(Instrument)(invalid)).toThrow()
  })

  test("capability errors carry outcome truth: writes state not_sent or unknown, reads do not", () => {
    const write = Schema.decodeUnknownSync(AdapterError)({
      _tag: "AdapterError",
      code: "TRANSPORT",
      message: "Socket lost after dispatch",
      outcome: "unknown",
    })
    expect(write.outcome).toBe("unknown")
    expect(
      Schema
        .decodeUnknownSync(AdapterError)({
          _tag: "AdapterError",
          code: "REJECTED",
          message: "lot size",
          outcome: "not_sent",
        })
        .outcome,
    )
      .toBe("not_sent")
    for (
      const bad of [
        {
          _tag: "AdapterError",
          code: "TRANSPORT",
          message: "write without outcome",
        },
        {
          _tag: "AdapterError",
          code: "TRANSPORT",
          message: "guessable",
          outcome: "maybe",
        },
        {
          _tag: "AdapterError",
          code: "NOT_A_CODE",
          message: "x",
          outcome: "not_sent",
        },
      ]
    ) expect(() => Schema.decodeUnknownSync(AdapterError)(bad)).toThrow()
    expect(
      Schema
        .decodeUnknownSync(AdapterError)({
          _tag: "AdapterError",
          code: "NO_DATA",
          message: "no history",
          outcome: null,
        })
        .outcome,
    )
      .toBeNull()
  })
})

describe("Telegram asset news boundaries", () => {
  test("keeps signed chat IDs exact, rejects usernames as owner identity", () => {
    expect(Schema.decodeUnknownSync(TelegramChatId)("-1001234567890")).toBe(
      "-1001234567890",
    )
    for (const bad of ["@owner", "-123", "0", 123]) {
      expect(() => Schema.decodeUnknownSync(TelegramUserId)(bad))
        .toThrow()
    }
  })
  test("requires cited asset news and cannot turn it into a broker intent", () => {
    const news = {
      id: "story-1",
      assets: [{ venue: "okx", id: "BTC-USDT" }],
      headline: "Issuer filing published",
      summary: "The issuer published a filing.",
      sources: [{
        id: "result-1",
        url: "https://www.sec.gov/Archives/filing",
        publisher: "SEC",
        publishedAt: null,
        retrievedAt: 1,
      }],
      discoveredAt: 1,
    }
    expect(Schema.decodeUnknownSync(NewsItem)(news)).toMatchObject({
      sources: [{ publishedAt: null }],
    })
    expect(() => Schema.decodeUnknownSync(Intent)(news)).toThrow()
    for (
      const invalid of [{ ...news, sources: [] }, { ...news, assets: [] }, {
        ...news,
        sources: [{ ...news.sources[0], url: "javascript:alert(1)" }],
      }, { ...news, summary: "x".repeat(601) }]
    ) {
      expect(() => Schema.decodeUnknownSync(NewsItem)(invalid)).toThrow()
    }
    expect(() =>
      Schema.decodeUnknownSync(NewsSelection)({
        assetIds: ["123"],
        sourceIds: ["result-1"],
        headline: "Filing",
        summary: "Published",
        submitOrder: true,
      }, strict)
    )
      .toThrow()
  })
})

describe("research component boundaries", () => {
  const optionInstrument: typeof Instrument.Type = {
    venue: "okx",
    id: "BTC-USD-261128-48000-C",
    symbol: "BTC-USD-261128-48000-C",
    name: "BTC option",
    kind: "option",
    quantityUnit: "contract",
    priceCurrency: "USDT",
    settlementCurrency: "BTC",
    tickSize: "0.0001",
    lotSize: "1",
    minQuantity: "1",
    contractValue: "0.01",
    contractValueCurrency: "BTC",
    option: {
      underlying: "BTC-USD",
      expiry: "2026-11-28",
      strike: "48000",
      right: "call",
    },
    orderTypes: ["limit"],
  }
  const discoveryItem = {
    instrument: optionInstrument,
    value: "12.5",
    unit: "contract",
    reason: "24h volume 12.5 contracts",
    quote: null,
    volume: "12.5",
    openInterest: "900",
    greeks: null,
  }
  const discovery = {
    venue: "okx",
    kind: "option",
    metric: "volume",
    window: "24h",
    universe: "OPTION family=BTC-USD",
    mode: "live",
    sourceAt: 100,
    receivedAt: 110,
    items: [discoveryItem],
  }
  test("bars are positive prices: a missing session is a gap, never a zero-price point", () => {
    const bar = {
      at: 60,
      open: "100",
      high: "110",
      low: "99",
      close: "105",
      volume: "1",
    }
    expect(
      Schema
        .decodeUnknownSync(HistoryData)({
          instrument: optionInstrument,
          currency: "USDT",
          range: "1m",
          interval: "1m",
          timezone: "UTC",
          session: "24/7",
          volumeUnit: "contract",
          adjustment: "none",
          mode: "live",
          sourceAt: 60,
          receivedAt: 110,
          partial: false,
          bars: [bar],
        })
        .bars,
    )
      .toEqual([bar])
    for (const zero of ["0", "0.000"]) {
      expect(() =>
        Schema.decodeUnknownSync(HistoryData)({
          instrument: optionInstrument,
          currency: "USDT",
          range: "1m",
          interval: "1m",
          timezone: "UTC",
          session: "24/7",
          volumeUnit: "contract",
          adjustment: "none",
          mode: "live",
          sourceAt: 60,
          receivedAt: 110,
          partial: false,
          bars: [{ ...bar, close: zero }],
        })
      )
        .toThrow()
    }
  })
  test("ranking keeps connector reasons and bounded per-venue items; options stay contracts", () => {
    const data = Schema.decodeUnknownSync(DiscoveryData)(discovery)
    expect(data.items[0]!.reason).toBe("24h volume 12.5 contracts")
    expect(data.items[0]!.instrument.quantityUnit).toBe("contract")
    expect(() =>
      Schema.decodeUnknownSync(DiscoveryData)({
        ...discovery,
        items: [{ ...discoveryItem, reason: 5 }],
      })
    )
      .toThrow()
    expect(() =>
      Schema.decodeUnknownSync(DiscoveryData)({
        ...discovery,
        items: [{
          ...discoveryItem,
          instrument: {
            ...optionInstrument,
            kind: "spot",
            option: null,
            quantityUnit: "base_asset",
            contractValue: "1",
            contractValueCurrency: "BTC",
          },
        }],
      })
    )
      .toThrow()
  })
  test("model selections carry only allowed refs plus optional bounded narrative", () => {
    const summary = Schema.decodeUnknownSync(PresentationSelection)({
      kind: "summary",
      resultIds: ["r1"],
      sourceIds: ["s1"],
      text: "Grounded narrative.",
    })
    expect(summary).toMatchObject({ text: "Grounded narrative." })
    const ranking = Schema.decodeUnknownSync(PresentationSelection)({
      kind: "ranking",
      resultId: "r2",
      itemIds: ["i1"],
    })
    expect("text" in ranking).toBe(false)
    for (
      const bad of [
        { kind: "summary", resultIds: [], sourceIds: [] },
        {
          kind: "chart",
          resultId: "r2",
          itemIds: ["i1"],
          text: "x".repeat(601),
        },
        {
          kind: "ranking",
          resultId: "r2",
          itemIds: ["i1"],
          component: "<svg onload=alert(1)>",
        },
        {
          kind: "options",
          resultId: "r2",
          itemIds: Array.makeBy(21, i => `i${i}`),
        },
      ]
    ) {
      expect(() => Schema.decodeUnknownSync(PresentationSelection)(bad, strict))
        .toThrow()
    }
  })
  test("market data capability descriptors stay honest and venue-bound", () => {
    expect(
      Schema.decodeUnknownSync(MarketDataCapabilities)({
        venue: "okx",
        history: true,
        discovery: true,
        optionChains: true,
        coverage: "OKX global demo spot and option markets",
      }),
    )
      .toMatchObject({ history: true })
    for (
      const bad of [{
        venue: "okx",
        history: true,
        discovery: true,
        optionChains: true,
      }, {
        venue: "",
        history: true,
        discovery: false,
        optionChains: false,
        coverage: "x",
      }]
    ) {
      expect(() => Schema.decodeUnknownSync(MarketDataCapabilities)(bad))
        .toThrow()
    }
  })
})
