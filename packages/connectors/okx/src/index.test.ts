import {
  behaviorContract,
  reconcileScenario,
  verifyOrderState,
} from "@heads-up/broker-testkit"
import type { AdapterError, PreparedOrder } from "@heads-up/contracts"
import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import { createHmac } from "node:crypto"
import type { Row } from "./codec"
import {
  createAdapter,
  createMarketData,
  createUsdConversion,
  type OkxConfig,
} from "./index"

const now = Date.UTC(2026, 10, 27, 12)
const config: OkxConfig = {
  profile: "global-demo",
  apiKey: "offline-key",
  secretKey: "offline-secret",
  passphrase: "offline-passphrase",
}
const spot: Row = {
  instType: "SPOT",
  instId: "BTC-USDT",
  baseCcy: "BTC",
  quoteCcy: "USDT",
  settleCcy: "",
  tickSz: "0.1",
  lotSz: "0.0001",
  minSz: "0.0001",
  state: "live",
}
const option: Row = {
  instType: "OPTION",
  instId: "BTC-USD-261225-60000-C",
  uly: "BTC-USD",
  quoteCcy: "",
  settleCcy: "BTC",
  ctVal: "0.01",
  ctMult: "1",
  ctValCcy: "BTC",
  tickSz: "0.0001",
  lotSz: "1",
  minSz: "1",
  expTime: String(Date.UTC(2026, 11, 25, 8)),
  stk: "60000",
  optType: "C",
  state: "live",
}
const envelope = (data: ReadonlyArray<unknown>, code = "0") =>
  Response.json({ code, msg: "", data })
interface Call {
  readonly url: URL
  readonly init: RequestInit
  readonly headers: Headers
  readonly body: Row | null
}
function fixture(connectorConfig: OkxConfig = config) {
  const calls: Call[] = []
  const state = {
    config: {
      uid: "demo-owner",
      acctLv: "3",
      perm: "read_only,trade",
      opAuth: "1",
    },
    order: {
      instId: "BTC-USDT",
      ordId: "42",
      clOrdId: "stable1",
      sz: "0.01",
      ordType: "limit",
      px: "60000.1",
      accFillSz: "0",
      avgPx: "",
      state: "live",
      uTime: String(now),
    },
    greeks: [{
      instId: option.instId,
      delta: "0.52",
      gamma: "0.00001",
      theta: "-12.5",
      vega: "30",
    }] as Row[],
    fills: [] as Row[],
    ticker: {
      instId: "BTC-USDT",
      bidPx: "60000",
      askPx: "60000.1",
      last: "60000",
      ts: String(now),
      vol24h: "2.5",
      volCcy24h: "150000",
      open24h: "59000",
    },
    writeReply: null as Response | null,
    throwWrite: false,
    missingOrder: false,
    candles: [[
      String(now - 86_400_000),
      "10",
      "12",
      "9",
      "11",
      "1.25",
      "1.25",
      "13.75",
      "1",
    ]] as unknown[][],
    index: { instId: "BTC-USD", idxPx: "60000.1234", ts: String(now) },
    override: null as
      | ((call: Call) => Response | Promise<Response> | undefined)
      | null,
  }
  const fetcher =
    (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.href
          : input.url,
      )
      const body = typeof init.body === "string"
        ? JSON.parse(init.body) as Row
        : null
      const call = { url, init, headers: new Headers(init.headers), body }
      calls.push(call)
      const overridden = state.override?.(call)
      if (overridden) return await overridden
      const path = url.pathname
      if (init.method === "POST") {
        // An ambiguous write may still have reached the venue: record it before any transport loss.
        if (path === "/api/v5/trade/order" && body) {
          state.order = {
            ...state.order,
            clOrdId: String(body.clOrdId ?? state.order.clOrdId),
            sz: String(body.sz ?? state.order.sz),
            ordType: String(body.ordType ?? state.order.ordType),
            px: typeof body.px === "string" ? body.px : "",
            state: "live",
            accFillSz: "0",
            avgPx: "",
            uTime: String(now),
          }
        }
        if (state.throwWrite) throw new TypeError("offline dropped response")
        if (state.writeReply) return state.writeReply.clone()
        return envelope([{
          sCode: "0",
          sMsg: "",
          ordId: "42",
          clOrdId: body?.clOrdId ?? state.order.clOrdId,
        }])
      }
      if (path === "/api/v5/public/time") {
        return envelope([{ ts: String(now + 4000) }])
      }
      if (path === "/api/v5/account/config") return envelope([state.config])
      if (path === "/api/v5/public/underlying") return envelope([["BTC-USD"]])
      if (path.endsWith("/instruments")) {
        const item = url.searchParams.get("instType") === "OPTION"
          ? option
          : spot
        return envelope([item])
      }
      if (path === "/api/v5/public/instrument-tick-bands") {
        return envelope([{
          instType: "OPTION",
          instFamily: "BTC-USD",
          tickBand: [{ minPx: "0", maxPx: "0.01", tickSz: "0.0001" }, {
            minPx: "0.01",
            maxPx: "100",
            tickSz: "0.001",
          }],
        }])
      }
      if (path === "/api/v5/account/balance") {
        return envelope([{
          totalEq: "5000.01",
          details: [{ ccy: "BTC", cashBal: "0.125", availBal: "0.125" }, {
            ccy: "USDT",
            cashBal: "1000",
            availBal: "1000",
          }],
        }])
      }
      if (path === "/api/v5/account/positions") {
        return envelope([{
          instId: option.instId,
          pos: "2",
          availPos: "2",
          mgnMode: "isolated",
          avgPx: "0.002",
          upl: "-0.00001",
        }])
      }
      if (path === "/api/v5/account/greeks") return envelope(state.greeks)
      if (path === "/api/v5/market/ticker") {
        return envelope([{
          ...state.ticker,
          instId: url.searchParams.get("instId"),
        }])
      }
      if (path === "/api/v5/market/tickers") return envelope([state.ticker])
      if (path === "/api/v5/public/open-interest") {
        return envelope([{ instId: option.instId, oi: "40", ts: String(now) }])
      }
      if (path === "/api/v5/trade/order") {
        return envelope(state.missingOrder ? [] : [state.order])
      }
      if (path === "/api/v5/trade/fills") return envelope(state.fills)
      if (path === "/api/v5/trade/orders-pending") {
        return envelope(
          url.searchParams.get("instType") === "SPOT" ? [state.order] : [],
        )
      }
      if (path === "/api/v5/trade/orders-history") return envelope([])
      if (path.endsWith("candles")) return envelope(state.candles)
      if (path === "/api/v5/market/index-tickers") {
        return envelope([state.index])
      }
      throw new Error(`Unexpected offline request ${path}`)
    }) as typeof fetch
  const dependencies = { fetch: fetcher, now: () => now }
  const adapter = createAdapter(connectorConfig, dependencies)
  return { adapter, dependencies, state, calls }
}
async function ticket(kind: "spot" | "option" = "spot") {
  const f = fixture()
  await Effect.runPromise(f.adapter.connect())
  const instruments = await Effect.runPromise(
    f.adapter.search({ text: "BTC", kind, limit: 10 }),
  )
  const order: PreparedOrder = {
    instrument: instruments[0]!,
    accountId: "demo-owner",
    side: "buy",
    quantity: kind === "spot" ? "0.01" : "1",
    orderType: "limit",
    limitPrice: kind === "spot" ? "60000.1" : "0.002",
    timeInForce: "GTC",
    closeOnly: false,
  }
  return { ...f, order }
}
const errorOf = <A>(effect: Effect.Effect<A, AdapterError>) => {
  const program = Effect.flip(effect)
  return Effect.runPromise(program)
}

test.each(
  [
    ["global-demo", "https://openapi.okx.com"],
    ["eea-demo", "https://eea.okx.com"],
  ] as const,
)(
  "%s pins time sync, account and order requests with exact signatures and immutable demo headers",
  async (profile, origin) => {
    const connectorConfig = {
      ...config,
      profile,
      baseUrl: "https://untrusted.invalid",
      headers: { "x-simulated-trading": "0" },
    }
    const f = fixture(connectorConfig)
    const pending = f.adapter.connect()
    expect(f.calls).toEqual([])
    await Effect.runPromise(pending)
    const instrument = (await Effect.runPromise(
      f.adapter.search({ text: "BTC", kind: "spot", limit: 1 }),
    ))[0]!
    await Effect.runPromise(
      f.adapter.submit({
        instrument,
        accountId: "demo-owner",
        side: "buy",
        quantity: "0.0012",
        orderType: "market",
        limitPrice: null,
        timeInForce: "GTC",
        closeOnly: false,
      }, "stable1"),
    )
    expect(f.calls[0]!.url.pathname).toBe("/api/v5/public/time")
    expect(f.calls.some(call => call.url.pathname === "/api/v5/account/config"))
      .toBe(true)
    for (const call of f.calls) {
      expect(call.url.origin).toBe(origin)
      expect(call.headers.get("x-simulated-trading")).toBe("1")
      expect(call.init.redirect).toBe("error")
      expect(call.init.signal).toBeInstanceOf(AbortSignal)
      if (!call.headers.has("OK-ACCESS-KEY")) continue
      const time = call.headers.get("OK-ACCESS-TIMESTAMP")!
      expect(time).toBe(new Date(now + 4000).toISOString())
      const expected = createHmac("sha256", config.secretKey)
        .update(
          time + call
            .init
            .method + call.url.pathname + call
            .url
            .search + (call.init.body ?? ""),
        )
        .digest("base64")
      expect(call.headers.get("OK-ACCESS-SIGN")).toBe(expected)
    }
    const write = f.calls.find(call => call.init.method === "POST")!
    expect(write.body).toEqual({
      instId: "BTC-USDT",
      tdMode: "cash",
      clOrdId: "stable1",
      side: "buy",
      ordType: "market",
      sz: "0.0012",
      tgtCcy: "base_ccy",
      banAmend: true,
    })
  },
)

test("option limit premium uses actual multiplier/currency, never OPTION market or reduceOnly", async () => {
  const f = await ticket("option")
  const preview = await Effect.runPromise(f.adapter.preview(f.order))
  expect(preview.maximumOutlay).toEqual({ amount: "0.00002", currency: "BTC" })
  expect(preview.order.instrument.option).toEqual({
    underlying: "BTC-USD",
    expiry: "2026-12-25",
    strike: "60000",
    right: "call",
  })
  const ack = await Effect.runPromise(f.adapter.submit(f.order, "option1"))
  expect(ack).toMatchObject({
    status: "working",
    filledQuantity: "0",
    averageFillPrice: null,
  })
  const body = f.calls.find(call => call.init.method === "POST")!.body!
  expect(body).toMatchObject({
    tdMode: "isolated",
    ordType: "limit",
    px: "0.002",
    sz: "1",
  })
  expect(body).not.toHaveProperty("reduceOnly")
  expect(body).not.toHaveProperty("pxUsd")
  expect(body).not.toHaveProperty("pxVol")
  const before = f.calls.filter(call => call.init.method === "POST").length
  expect(
    await errorOf(f
      .adapter
      .submit({ ...f.order, orderType: "market", limitPrice: null }, "bad1")),
  )
    .toMatchObject({ code: "UNSUPPORTED", outcome: "not_sent" })
  expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(
    before,
  )
})

test("account option permission, account binding, precision, DAY and tick bands reject before transmission", async () => {
  const f = await ticket("option")
  for (
    const order of [
      { ...f.order, accountId: "other" },
      { ...f.order, quantity: "0.5" },
      { ...f.order, limitPrice: "0.0101" },
      { ...f.order, timeInForce: "DAY" as const },
      { ...f.order, quantity: "NaN" },
    ]
  ) {
    expect((await errorOf(f.adapter.submit(order, "bad1"))).outcome).toBe(
      "not_sent",
    )
  }
  expect(f.calls.filter(call => call.init.method === "POST")).toEqual([])
  f.state.config.opAuth = "0"
  await Effect.runPromise(f.adapter.connect())
  expect(f.adapter.capabilities.kinds).toEqual(["spot"])
  expect(await errorOf(f.adapter.submit(f.order, "bad2"))).toMatchObject({
    code: "PERMISSION",
    outcome: "not_sent",
  })
})

test("account and positions preserve balances, fractional spot holdings and unavailable facts", async () => {
  const f = await ticket()
  const account = await Effect.runPromise(f.adapter.account())
  expect(account).toMatchObject({
    accountId: "demo-owner",
    environment: "demo",
    equity: { amount: "5000.01", currency: "USD" },
    dayPnl: null,
  })
  expect(account.available).toContainEqual({ amount: "0.125", currency: "BTC" })
  const positions = await Effect.runPromise(f.adapter.positions())
  expect(positions.find(position => position.instrument.kind === "spot"))
    .toMatchObject({
      quantity: "0.125",
      averageCost: null,
      unrealizedPnl: null,
    })
  expect(positions.find(position => position.instrument.kind === "option"))
    .toMatchObject({
      quantity: "2",
      unrealizedPnl: { amount: "-0.00001", currency: "BTC" },
      greeks: { delta: "0.52", gamma: "0.00001", theta: "-12.5", vega: "30" },
    })
  expect((await Effect.runPromise(f.adapter.orders()))[0]).toMatchObject({
    venueOrderId: "42",
    filledQuantity: "0",
    averageFillPrice: null,
  })
})

test("shared broker-testkit validates real acknowledgement, partial fill, cancel race and final reconciliation", async () => {
  const f = await ticket()
  const ack = await Effect.runPromise(f.adapter.submit(f.order, "stable1"))
  await Effect.runPromise(verifyOrderState(ack, ack))
  expect(ack.status).toBe("working")
  f.state.order.accFillSz = "0.004"
  f.state.order.avgPx = "60000.05"
  f.state.order.state = "partially_filled"
  f.state.fills = [
    {
      instId: "BTC-USDT",
      tradeId: "9001",
      ordId: "42",
      billId: "7001",
      fillSz: "0.001",
      fillPx: "60000",
      ts: String(now),
    },
    {
      instId: "BTC-USDT",
      tradeId: "9002",
      ordId: "42",
      billId: "7002",
      fillSz: "0.003",
      fillPx: "60000.1",
      ts: String(now),
    },
  ]
  const partial = await Effect.runPromise(reconcileScenario(f.adapter, ack))
  expect(partial).toMatchObject({
    filledQuantity: "0.004",
    remainingQuantity: "0.006",
    averageFillPrice: { amount: "60000.05", currency: "USDT" },
  })
  const fillCall = f.calls.find(call =>
    call.url.pathname === "/api/v5/trade/fills"
  )!
  expect(fillCall.url.searchParams.get("ordId")).toBe("42")
  expect(fillCall.headers.get("x-simulated-trading")).toBe("1")
  const pending = await Effect.runPromise(f.adapter.cancel(ack, "cancel1"))
  expect(pending).toMatchObject({
    status: "cancel_pending",
    filledQuantity: "0.004",
    remainingQuantity: "0.006",
  })
  f.state.order.accFillSz = "0.006"
  f.state.order.state = "canceled"
  f.state.fills = [...f.state.fills, {
    instId: "BTC-USDT",
    tradeId: "9003",
    ordId: "42",
    billId: "7003",
    fillSz: "0.002",
    fillPx: "60000",
    ts: String(now),
  }, {
    instId: "BTC-USDT",
    tradeId: "9002",
    ordId: "42",
    billId: "7004",
    fillSz: "0.003",
    fillPx: "60000.1",
    ts: String(now),
  }]
  const canceled = await Effect.runPromise(reconcileScenario(f.adapter, ack))
  expect(canceled).toMatchObject({
    status: "canceled",
    filledQuantity: "0.006",
    remainingQuantity: "0.004",
  })
  const writes = f.calls.filter(call => call.init.method === "POST").length
  await Effect.runPromise(f.adapter.cancel(ack, "cancel2"))
  expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(
    writes,
  )
})

test("order operations project structural state and full instrument refs without weakening identity validation", async () => {
  const f = await ticket()
  const ack = await Effect.runPromise(f.adapter.submit(f.order, "stable1"))
  const richer = { ...ack, instrument: f.order.instrument }
  expect(await Effect.runPromise(f.adapter.reconcile(richer))).toMatchObject({
    venueOrderId: "42",
    status: "working",
  })
  expect(await Effect.runPromise(f.adapter.cancel(richer, "cancelrich")))
    .toMatchObject({ venueOrderId: "42", status: "cancel_pending" })
  const requests = f.calls.length
  expect(await errorOf(f.adapter.reconcile({ ...richer, clientOrderId: "" })))
    .toMatchObject({ code: "NO_DATA" })
  expect(f.calls).toHaveLength(requests)
  expect(
    await errorOf(f
      .adapter
      .reconcile({
        ...richer,
        instrument: {
          ...f
            .order
            .instrument,
          venue: "foreign",
        },
      })),
  )
    .toMatchObject({ code: "PERMISSION", outcome: "not_sent" })
})

test("reconcile cross-checks deduped per-execution records; auxiliary fill failures never invent data", async () => {
  const f = await ticket()
  const ack = await Effect.runPromise(f.adapter.submit(f.order, "stable1"))
  f.state.order = {
    ...f.state.order,
    accFillSz: "0.005",
    avgPx: "60000.5",
    state: "partially_filled",
  }
  // Execution records exceeding the reported cumulative fill reject the snapshot as invalid data.
  f.state.fills = [{
    instId: "BTC-USDT",
    tradeId: "9001",
    ordId: "42",
    billId: "7001",
    fillSz: "0.02",
    fillPx: "60000",
    ts: String(now),
  }]
  expect(await errorOf(f.adapter.reconcile(ack))).toMatchObject({
    code: "NO_DATA",
  })
  // A fill belonging to another order is rejected, never merged.
  f.state.fills = [{
    instId: "BTC-USDT",
    tradeId: "9002",
    ordId: "43",
    billId: "7002",
    fillSz: "0.001",
    fillPx: "60000",
    ts: String(now),
  }]
  expect(await errorOf(f.adapter.reconcile(ack))).toMatchObject({
    code: "NO_DATA",
  })
  // Duplicate tradeId rows are execution deduplication, not double counting.
  const one = {
    instId: "BTC-USDT",
    tradeId: "9003",
    ordId: "42",
    billId: "7003",
    fillSz: "0.005",
    fillPx: "60000.5",
    ts: String(now),
  }
  f.state.fills = [one, { ...one, billId: "7004" }]
  expect(await Effect.runPromise(f.adapter.reconcile(ack))).toMatchObject({
    filledQuantity: "0.005",
  })
  // A failed auxiliary execution read degrades the cross-check only; genuine order-level records stay authoritative.
  f.state.override = call =>
    call.url.pathname === "/api/v5/trade/fills"
      ? new Response("bad", { status: 503 })
      : undefined
  expect(await Effect.runPromise(f.adapter.reconcile(ack))).toMatchObject({
    filledQuantity: "0.005",
    averageFillPrice: { amount: "60000.5" },
  })
})

test("cancel is owned and quote-independent; absent order history never authorizes a retry", async () => {
  const f = await ticket()
  const ack = await Effect.runPromise(f.adapter.submit(f.order, "stable1"))
  f.state.override = call =>
    call.url.pathname.includes("ticker") ? envelope([], "50011") : undefined
  await Effect.runPromise(f.adapter.cancel(ack, "cancel1"))
  const writes = f.calls.filter(call => call.init.method === "POST").length
  expect(
    await errorOf(f.adapter.cancel({ ...ack, accountId: "other" }, "cancel2")),
  )
    .toMatchObject({ code: "PERMISSION", outcome: "not_sent" })
  f.state.order.clOrdId = "other-client"
  expect(await errorOf(f.adapter.cancel(ack, "cancel3"))).toMatchObject({
    code: "PERMISSION",
    outcome: "not_sent",
  })
  expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(
    writes,
  )
  f.state.missingOrder = true
  expect(await errorOf(f.adapter.reconcile(ack))).toMatchObject({
    code: "NO_DATA",
    outcome: "unknown",
  })
})

test("per-item errors, top-level errors, malformed success and transport ambiguity have distinct write outcomes", async () => {
  for (
    const [response, expected] of [
      [envelope([{ sCode: "51010", sMsg: "private details" }]), {
        code: "PERMISSION",
        outcome: "not_sent",
      }],
      [envelope([], "50011"), { code: "RATE_LIMIT", outcome: "not_sent" }],
      [envelope([], "50004"), { code: "TRANSPORT", outcome: "unknown" }],
      [envelope([{ sCode: "0", clOrdId: "stable1" }]), {
        code: "NO_DATA",
        outcome: "unknown",
      }],
      [new Response("bad", { status: 503 }), {
        code: "TRANSPORT",
        outcome: "unknown",
      }],
    ] as const
  ) {
    const f = await ticket()
    f.state.writeReply = response
    expect(await errorOf(f.adapter.submit(f.order, "stable1"))).toMatchObject(
      expected,
    )
    expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(1)
  }
  const f = await ticket()
  f.state.throwWrite = true
  expect(await errorOf(f.adapter.submit(f.order, "stable1"))).toMatchObject({
    code: "TRANSPORT",
    outcome: "unknown",
  })
  expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(1)
})

test("read-only market history preserves actual OHLC/base units, rejects malformed order and never invents missing data", async () => {
  const f = fixture()
  const market = createMarketData(config, f.dependencies)
  const request = {
    instrument: { venue: "okx", id: "BTC-USDT" },
    range: "1m",
    interval: "1d",
  } as const
  const history = await Effect.runPromise(market.history(request))
  expect(history).toMatchObject({
    currency: "USDT",
    volumeUnit: "BTC",
    timezone: "UTC",
    interval: "1d",
    partial: true,
  })
  expect(history.bars[0]).toEqual({
    at: now - 86_400_000,
    open: "10",
    high: "12",
    low: "9",
    close: "11",
    volume: "1.25",
  })
  expect(
    f.calls.find(call => call.url.pathname.endsWith("history-candles"))!
      .url
      .searchParams
      .get("bar"),
  )
    .toBe("1Dutc")
  f.state.candles = [[
    String(now - 86_400_000),
    "10",
    "8",
    "9",
    "11",
    "1",
    "1",
    "1",
    "1",
  ]]
  expect(await errorOf(market.history(request))).toMatchObject({
    code: "NO_DATA",
  })
  f.state.candles = []
  expect(await errorOf(market.history(request))).toMatchObject({
    code: "NO_DATA",
  })
  expect(f.calls.some(call => call.init.method !== "GET")).toBe(false)
})

test("ranking uses real quote volume with disclosed currency/universe; stale quotes fail", async () => {
  const f = fixture()
  const market = createMarketData(config, f.dependencies)
  const request = {
    venue: "okx",
    kind: "spot",
    scope: "USDT",
    metric: "volume",
    window: "24h",
    limit: 10,
  } as const
  const discovery = await Effect.runPromise(market.discover(request))
  expect(discovery.items[0]).toMatchObject({
    value: "150000",
    unit: "USDT",
    volume: "2.5",
    openInterest: null,
    greeks: null,
    instrument: { id: "BTC-USDT" },
  })
  expect(discovery.universe).toContain("quote=USDT")
  f.state.ticker.ts = String(now - 20_000)
  expect(await errorOf(market.discover(request))).toMatchObject({
    code: "STALE",
  })
})

test("USD conversion requires exact fresh public USD index and never USDT parity", async () => {
  const f = fixture()
  const convert = createUsdConversion(config, f.dependencies)
  expect(
    await Effect.runPromise(convert({ amount: "0.00002", currency: "BTC" })),
  )
    .toEqual({ amount: "1.200002468", currency: "USD" })
  expect(f.calls[0]!.url.search).toBe("?instId=BTC-USD")
  expect(await errorOf(convert({ amount: "1", currency: "USDT" })))
    .toMatchObject({ code: "NO_DATA" })
  f.state.index.ts = String(now - 15_001)
  expect(await errorOf(convert({ amount: "1", currency: "BTC" })))
    .toMatchObject({ code: "STALE" })
  expect(await Effect.runPromise(convert({ amount: "1.25", currency: "USD" })))
    .toEqual({ amount: "1.25", currency: "USD" })
})

test("disconnect aborts in-flight transport and disables writes without replay", async () => {
  const f = await ticket()
  const started = Promise.withResolvers<void>()
  f.state.override = call => {
    if (call.url.pathname !== "/api/v5/account/balance") return undefined
    started.resolve()
    const pending = Promise.withResolvers<Response>()
    call.init.signal!.addEventListener(
      "abort",
      () => pending.reject(new TypeError("aborted")),
      { once: true },
    )
    return pending.promise
  }
  const pending = errorOf(f.adapter.account())
  await started.promise
  await Effect.runPromise(f.adapter.disconnect())
  expect(await pending).toMatchObject({ code: "TRANSPORT" })
  expect(await errorOf(f.adapter.submit(f.order, "stable2"))).toMatchObject({
    code: "AUTH_REQUIRED",
    outcome: "not_sent",
  })
  expect(f.calls.filter(call => call.init.method === "POST")).toEqual([])
})

test("write schemas reject malformed codes and excess envelope fields as unknown, never retrying", async () => {
  for (
    const response of [
      envelope([{ sCode: 0, ordId: "42", clOrdId: "stable1" }]),
      Response.json({
        code: "0",
        msg: "",
        data: [{ sCode: "0", ordId: "42", clOrdId: "stable1" }],
        injected: true,
      }),
    ]
  ) {
    const f = await ticket()
    f.state.writeReply = response
    expect(await errorOf(f.adapter.submit(f.order, "stable1"))).toMatchObject({
      code: "NO_DATA",
      outcome: "unknown",
    })
    expect(f.calls.filter(call => call.init.method === "POST")).toHaveLength(1)
  }
  const f = await ticket()
  f.state.writeReply = envelope([{ sCode: "51010", sMsg: "" }], "1")
  expect(await errorOf(f.adapter.submit(f.order, "stable1"))).toMatchObject({
    code: "PERMISSION",
    outcome: "not_sent",
  })
})

test("canonical money multiplication retains more than decimal.js default precision", async () => {
  const f = fixture()
  f.state.index.idxPx = "60000.123456789012345678901234567890"
  const convert = createUsdConversion(config, f.dependencies)
  expect(
    await Effect.runPromise(convert({ amount: "0.00002", currency: "BTC" })),
  )
    .toEqual({
      amount: "1.2000024691357802469135780246913578",
      currency: "USD",
    })
})

test("historical pagination has a hard call bound and reports truncated coverage", async () => {
  const f = fixture()
  let page = 0
  f.state.override = call => {
    if (!call.url.pathname.endsWith("history-candles")) return undefined
    const offset = page++ * 100
    return envelope(
      Array.makeBy(
        100,
        (
          index,
        ) => [
          String(now - (offset + index + 1) * 3_600_000),
          "10",
          "12",
          "9",
          "11",
          "1",
          "1",
          "11",
          "1",
        ],
      ),
    )
  }
  const market = createMarketData(config, f.dependencies)
  const history = await Effect.runPromise(
    market.history({
      instrument: { venue: "okx", id: "BTC-USDT" },
      range: "1y",
      interval: "1h",
    }),
  )
  expect(page).toBeLessThanOrEqual(4)
  expect(history.partial).toBe(true)
  expect(history.bars).toHaveLength(240)
  expect(history.bars[0]!.at).toBe(now - 240 * 3_600_000)
  expect(history.bars[239]!.at).toBe(now - 3_600_000)
  expect(
    f.calls.filter(call => call.url.pathname.endsWith("history-candles"))[1]!
      .url
      .searchParams
      .get("after"),
  )
    .toBe(String(now - 100 * 3_600_000))
})

test("owned sells and missing quotes fail honestly before a POST", async () => {
  const f = await ticket()
  expect(
    await errorOf(f
      .adapter
      .submit(
        { ...f.order, side: "sell", quantity: "0.2", closeOnly: true },
        "sell1",
      )),
  )
    .toMatchObject({ code: "PERMISSION", outcome: "not_sent" })
  f.state.ticker.bidPx = ""
  f.state.ticker.askPx = ""
  f.state.ticker.last = ""
  expect(await errorOf(f.adapter.quote({ venue: "okx", id: "BTC-USDT" })))
    .toMatchObject({ code: "NO_DATA" })
  expect(f.calls.filter(call => call.init.method === "POST")).toEqual([])
})

test("OPTION research keeps exact contracts, contract volume and genuine open interest", async () => {
  const f = fixture()
  f.state.ticker = {
    ...f.state.ticker,
    instId: String(option.instId),
    bidPx: "0.0019",
    askPx: "0.002",
    last: "0.002",
    open24h: "0.001",
    vol24h: "8",
  }
  const market = createMarketData(config, f.dependencies)
  const data = await Effect.runPromise(
    market.discover({
      venue: "okx",
      kind: "option",
      scope: "BTC-USD",
      metric: "open_interest",
      window: "24h",
      limit: 5,
      expiry: "2026-12-25",
    }),
  )
  expect(data.items[0]).toMatchObject({
    instrument: {
      id: option.instId,
      quantityUnit: "contract",
      contractValue: "0.01",
      priceCurrency: "BTC",
    },
    value: "40",
    unit: "contract",
    volume: "8",
    openInterest: "40",
    greeks: null,
  })
  expect(data.universe).toContain("family=BTC-USD expiry=2026-12-25")
  const history = await Effect.runPromise(
    market.history({
      instrument: {
        venue: "okx",
        id: String(option.instId),
      },
      range: "1m",
      interval: "1d",
    }),
  )
  expect(history).toMatchObject({ currency: "BTC", volumeUnit: "contract" })
  expect(f.calls.every(call => call.init.method === "GET")).toBe(true)
})

test("missing credentials and production profiles never initiate transport", async () => {
  const f = fixture()
  const missing = createAdapter({ ...config, apiKey: "" }, f.dependencies)
  expect(await errorOf(missing.connect())).toMatchObject({
    code: "AUTH_REQUIRED",
  })
  for (
    const profile of [
      "production",
      "eea-production",
      "https://eea.okx.com",
      "",
      "toString",
    ]
  ) {
    const unsupported = createAdapter({
      ...config,
      profile: profile as OkxConfig["profile"],
    }, f.dependencies)
    expect(await errorOf(unsupported.connect())).toMatchObject({
      code: "UNSUPPORTED",
      outcome: "not_sent",
    })
  }
  expect(f.calls).toEqual([])
})

test("shared behavior contract: ack, fill/cancel conservation, unknown recovery and pre-send gates", async () => {
  const f = fixture()
  await Effect.runPromise(f.adapter.connect())
  const instruments = await Effect.runPromise(
    f.adapter.search({ text: "BTC", kind: "spot", limit: 1 }),
  )
  const instrument = instruments[0]!
  let fills = 0
  try {
    await behaviorContract({
      instrument,
      accountId: "demo-owner",
      clientOrderId: suffix => `suite${suffix}`,
      prepare: async () => ({
        instrument,
        accountId: "demo-owner",
        side: "buy",
        quantity: "0.01",
        orderType: "limit",
        limitPrice: "60000.1",
        timeInForce: "GTC",
        closeOnly: false,
      }),
      submit: (order, clientOrderId) =>
        Effect.runPromise(f.adapter.submit(order, clientOrderId)),
      cancel: (ref, cancelRequestId) =>
        Effect.runPromise(f.adapter.cancel(ref, cancelRequestId)),
      reconcile: ref => Effect.runPromise(f.adapter.reconcile(ref)),
      venueAccept: clientOrderId => {
        if (f.state.order.clOrdId !== clientOrderId) {
          throw new Error(`fixture order ${clientOrderId} was never accepted`)
        }
        return f.state.order.ordId
      },
      venueFill: (venueOrderId, quantity, price) => {
        fills++
        if (venueOrderId !== f.state.order.ordId) {
          throw new Error("fixture fill targeted an unknown order")
        }
        f.state.order = {
          ...f.state.order,
          accFillSz: quantity,
          avgPx: price,
          state: "partially_filled",
          uTime: String(now),
        }
        f.state.fills = [{
          instId: f.state.order.instId,
          ordId: venueOrderId,
          tradeId: `t${fills}`,
          fillSz: quantity,
          fillPx: price,
          billId: `b${fills}`,
          ts: String(now),
        }]
      },
      venueCancel: (venueOrderId, filledQuantity, price) => {
        if (venueOrderId !== f.state.order.ordId) {
          throw new Error("fixture cancel targeted an unknown order")
        }
        f.state.order = {
          ...f.state.order,
          accFillSz: filledQuantity,
          avgPx: price ?? "",
          state: "canceled",
          uTime: String(now),
        }
      },
      breakTransport: () => {
        f.state.throwWrite = true
      },
      restoreTransport: () => {
        f.state.throwWrite = false
      },
      setStale: () => {
        f.state.ticker = { ...f.state.ticker, ts: String(now - 60_000) }
      },
      setFresh: () => {
        f.state.ticker = { ...f.state.ticker, ts: String(now) }
      },
      submissions: () =>
        f
          .calls
          .filter(call =>
            call.init.method === "POST"
            && call.url.pathname === "/api/v5/trade/order"
          )
          .length,
    })
  } finally {
    f.state.throwWrite = false
  }
})

test("HTTP status classes and suspended instruments map to honest typed failures", async () => {
  const f = await ticket()
  for (
    const [status, expected] of [[401, "AUTH_REQUIRED"], [403, "PERMISSION"], [
      429,
      "RATE_LIMIT",
    ], [500, "TRANSPORT"]] as const
  ) {
    f.state.override = () => new Response("{}", { status })
    expect(await errorOf(f.adapter.account())).toMatchObject({ code: expected })
  }
  f.state.override = null
  f.state.ticker.ts = ""
  expect(await errorOf(f.adapter.quote({ venue: "okx", id: "BTC-USDT" })))
    .toMatchObject({ code: "NO_DATA" })
})

test("HTTP failures expose bounded provider codes, never response messages", async () => {
  const f = fixture()
  f.state.override = () =>
    Response.json({
      code: "50113",
      msg: "secret-must-not-be-echoed",
      data: [],
    }, { status: 400 })
  const error = await errorOf(f.adapter.quote({ venue: "okx", id: "BTC-USDT" }))
  expect(error).toMatchObject({
    code: "TRANSPORT",
    message:
      "OKX HTTP 400 (50113) /api/v5/public/instruments?instType=SPOT&instId=BTC-USDT",
  })
  expect(error.message).not.toContain("secret-must-not-be-echoed")
  expect(error.message).not.toContain("ordId=")
  expect(error.message).not.toContain("signature=")
})

test("spot lookup ignores option-family failures without disabling explicit option intent", async () => {
  const f = fixture()
  await Effect.runPromise(f.adapter.connect())
  // Connection bootstrap has separate instrument-discovery calls.
  f.calls.length = 0
  f.state.override = call =>
    call.url.pathname.endsWith("/underlying")
      ? Promise.reject(new Error("unexpected option-family lookup"))
      : undefined
  const spot = await Effect.runPromise(
    f.adapter.search({ text: "BTC-USDT", limit: 1 }),
  )
  expect(spot.map(item => item.id)).toEqual(["BTC-USDT"])
  expect(
    f.calls.some(call => call.url.pathname.endsWith("/underlying")),
  )
    .toBe(false)
  f.state.override = null
  const explicitOption = await Effect.runPromise(
    f.adapter.search({
      text: "BTC-USD",
      option: { right: "call" },
      limit: 1,
    }),
  )
  expect(explicitOption.map(item => item.id)).toEqual([String(option.instId)])
  const exactContract = await Effect.runPromise(
    f.adapter.search({ text: String(option.instId), limit: 1 }),
  )
  expect(exactContract.map(item => item.id)).toEqual([String(option.instId)])
})

test("search prefers instruments the connected demo account can actually trade", async () => {
  const f = fixture()
  await Effect.runPromise(f.adapter.connect())
  f.state.override = call =>
    call.url.pathname.endsWith("/instruments")
      && call.url.pathname.startsWith("/api/v5/account")
      && call.url.searchParams.get("instType") === "SPOT"
      ? Response.json({ code: "0", msg: "", data: [] })
      : undefined
  const listed = await Effect.runPromise(
    f.adapter.search({ text: "BTC", kind: "spot", limit: 5 }),
  )
  expect(listed).toEqual([])
  f.state.override = null
  const tradable = await Effect.runPromise(
    f.adapter.search({ text: "BTC", kind: "spot", limit: 5 }),
  )
  expect(tradable.map(instrument => instrument.id)).toEqual(["BTC-USDT"])
  const disconnected = createAdapter(config, f.dependencies)
  const unconnected = await Effect.runPromise(
    disconnected.search({ text: "BTC", kind: "spot", limit: 5 }),
  )
  expect(unconnected.map(instrument => instrument.id)).toEqual(["BTC-USDT"])
})

test("spot holdings display a pair the connected account can trade, not an unavailable public listing", async () => {
  const f = fixture()
  await Effect.runPromise(f.adapter.connect())
  const usdc = { ...spot, instId: "BTC-USDC", quoteCcy: "USDC" }
  f.state.override = call =>
    call.url.pathname.endsWith("/instruments")
      && call.url.searchParams.get("instType") === "SPOT"
      ? envelope(
        call.url.pathname.startsWith("/api/v5/account") ? [usdc] : [spot, usdc],
      )
      : undefined
  const positions = await Effect.runPromise(f.adapter.positions())
  expect(
    positions.filter(position => position.instrument.kind === "spot").map(
      position => position.instrument.id,
    ),
  )
    .toEqual(["BTC-USDC"])
})
