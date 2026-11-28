import {
  behaviorContract,
  reconcileScenario,
  verifyOrderState,
} from "@heads-up/broker-testkit"
import { type BrokerAdapter, type PreparedOrder } from "@heads-up/contracts"
import {
  type Contract,
  type ContractDetails,
  type Execution,
  OptionType,
  type Order,
  type ScannerSubscription,
  SecType,
} from "@stoqey/ib"
import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { EventEmitter, once } from "node:events"
import { number } from "./decimal"
import {
  createAdapter,
  createMarketData,
  createSqliteIbkrStore,
  type IbkrConfig,
  type IbkrDependencies,
  type IbkrTransport,
} from "./index"

const now = 1_800_000_000_000
const config: IbkrConfig = {
  host: "127.0.0.1",
  port: 4002,
  clientId: 17,
  accountId: "offline-paper-account",
  paperVerified: true,
  readWriteVerified: true,
  timeoutMs: 100,
  reconnectAttempts: 0,
}
const stock: Contract = {
  conId: 101,
  symbol: "TEST",
  secType: SecType.STK,
  exchange: "SMART",
  currency: "EUR",
  primaryExch: "TESTEX",
}
const option: Contract = {
  conId: 202,
  symbol: "TEST",
  localSymbol: "TEST 20270115 C10",
  secType: SecType.OPT,
  exchange: "SMART",
  currency: "EUR",
  lastTradeDateOrContractMonth: "20270115",
  strike: 10,
  right: OptionType.Call,
  multiplier: 10,
  tradingClass: "TEST",
}
function details(contract: Contract): ContractDetails {
  return {
    contract,
    longName: "Offline contract fixture",
    minTick: 0.05,
    minSize: 1,
    sizeIncrement: 1,
    orderTypes: "MKT,LMT",
    underSymbol: "TEST",
    timeZoneId: "Europe/Berlin",
    liquidHours: "20270101:CLOSED",
  }
}
class FixtureGateway extends EventEmitter implements IbkrTransport {
  accounts = config.accountId
  autoId = true
  mode = 3
  loseAfterSend = false
  fillOnCancel = false
  held: Array<{ contract: Contract; quantity: number; average: number }> = []
  sent: Array<{ id: number; contract: Contract; order: Order }> = []
  canceled: number[] = []
  released: Array<[string, number]> = []
  summaries = 0
  foreignSellQuantity = 0
  connect() {
    if (this.autoId) this.emit("nextValidId", 51)
    this.emit("fixture-connected")
  }
  disconnect() {
    this.emit("disconnected")
  }
  reqManagedAccts() {
    this.emit("managedAccounts", this.accounts)
  }
  reqIds() {}
  reqAccountSummary(id: number) {
    this.summaries++
    this.emit(
      "accountSummary",
      id,
      "another-account",
      "NetLiquidation",
      "999999",
      "USD",
    )
    this.emit(
      "accountSummary",
      id,
      config.accountId,
      "NetLiquidation",
      "1000",
      "EUR",
    )
    this.emit(
      "accountSummary",
      id,
      config.accountId,
      "AvailableFunds",
      "800",
      "EUR",
    )
    this.emit("accountSummaryEnd", id)
  }
  cancelAccountSummary(id: number) {
    this.released.push(["account", id])
  }
  reqPnL(id: number) {
    this.emit("pnl", id, 12)
  }
  cancelPnL(id: number) {
    this.released.push(["pnl", id])
  }
  reqPositions() {
    this.emit("position", "another-account", stock, 999, 1)
    for (const row of this.held) {
      this.emit(
        "position",
        config.accountId,
        row.contract,
        row.quantity,
        row.average,
      )
    }
    this.emit("positionEnd")
  }
  cancelPositions() {
    this.released.push(["positions", 0])
  }
  reqAccountUpdates(subscribe: boolean) {
    if (!subscribe) return
    for (const row of this.held) {
      this.emit(
        "updatePortfolio",
        row.contract,
        row.quantity,
        25,
        250,
        row.average,
        8,
        0,
        config.accountId,
      )
    }
    this.emit("accountDownloadEnd", config.accountId)
  }
  reqMatchingSymbols(id: number) {
    this.emit("symbolSamples", id, [{
      contract: stock,
      derivativeSecTypes: ["OPT"],
    }])
  }
  reqContractDetails(id: number, contract: Contract) {
    this.emit(
      "contractDetails",
      id,
      details(
        contract.secType === SecType.OPT || contract.conId === 202
          ? option
          : stock,
      ),
    )
    this.emit("contractDetailsEnd", id)
  }
  reqSecDefOptParams(id: number) {
    this.emit(
      "securityDefinitionOptionParameter",
      id,
      "SMART",
      101,
      "TEST",
      "10",
      ["20270115"],
      [10],
    )
    this.emit("securityDefinitionOptionParameterEnd", id)
  }
  reqMktData(
    id: number,
    _contract: Contract,
    generic: string | null,
    snapshot: boolean,
  ) {
    this.emit("marketDataType", id, this.mode)
    this.emit("tickPrice", id, 1, 9.95)
    this.emit("tickPrice", id, 2, 10)
    this.emit("tickPrice", id, 4, 10)
    this.emit("tickPrice", id, 9, 8)
    this.emit("tickString", id, 45, String(now / 1000))
    this.emit("tickSize", id, 8, 500)
    this.emit("tickSize", id, 27, 400)
    if (generic) {
      this.emit(
        "tickOptionComputation",
        id,
        13,
        0,
        0.2,
        0.5,
        10,
        0,
        0.1,
        0.2,
        -0.1,
        10,
      )
    }
    if (snapshot) this.emit("tickSnapshotEnd", id)
  }
  cancelMktData(id: number) {
    this.released.push(["quote", id])
  }
  reqMarketDataType() {}
  reqMarketRule(id: number) {
    this.emit("marketRule", id, [{ lowEdge: 0, increment: 0.05 }])
  }
  placeOrder(id: number, contract: Contract, order: Order) {
    this.sent.push({ id, contract, order })
    if (this.loseAfterSend) {
      this.emit("disconnected")
      return
    }
    this.emit(
      "openOrder",
      id,
      contract,
      { ...order, orderId: id, permId: 901 },
      { status: "Submitted" },
    )
    this.emit(
      "orderStatus",
      id,
      "Submitted",
      0,
      order.totalQuantity,
      0,
      901,
      0,
      0,
      17,
    )
  }
  cancelOrder(id: number) {
    this.canceled.push(id)
    const row = this.sent.find(r => r.id === id)!
    this.emit(
      "orderStatus",
      id,
      this.fillOnCancel ? "Filled" : "Cancelled",
      this.fillOnCancel ? row.order.totalQuantity : 0,
      this.fillOnCancel ? 0 : row.order.totalQuantity,
      this.fillOnCancel ? 10 : 0,
      901,
      0,
      10,
      17,
    )
  }
  reqOpenOrders() {
    for (const row of this.sent) {
      if (!this.loseAfterSend && !this.canceled.includes(row.id)) {
        this.emit(
          "openOrder",
          row.id,
          row.contract,
          { ...row.order, orderId: row.id, permId: 901 },
          { status: "Submitted" },
        )
      }
    }
    this.emit("openOrderEnd")
  }
  reqAllOpenOrders() {
    if (this.foreignSellQuantity) {
      this.emit("openOrder", 500, stock, {
        account: config.accountId,
        clientId: 99,
        action: "SELL",
        totalQuantity: this.foreignSellQuantity,
      }, { status: "Submitted" })
    }
    this.reqOpenOrders()
  }
  reqCompletedOrders() {
    this.emit("completedOrdersEnd")
  }
  reqExecutions(id: number) {
    this.emit("execDetailsEnd", id)
  }
  reqScannerParameters() {
    this.emit(
      "scannerParameters",
      "<locationCode>STK.US.MAJOR</locationCode><scanCode>MOST_ACTIVE</scanCode><scanCode>TOP_PERC_GAIN</scanCode>",
    )
  }
  reqScannerSubscription(id: number, _subscription: ScannerSubscription) {
    this.emit("scannerData", id, 0, details(stock), "", "", "")
    this.emit("scannerDataEnd", id)
  }
  cancelScannerSubscription(id: number) {
    this.released.push(["scanner", id])
  }
  reqHistoricalData(id: number) {
    this.emit(
      "historicalData",
      id,
      String((now - 60_000) / 1000),
      8,
      11,
      7,
      10,
      42,
    )
    this.emit("historicalData", id, "finished-start-end", -1, -1, -1, -1, -1)
  }
  cancelHistoricalData(id: number) {
    this.released.push(["history", id])
  }
}
function fixture(overrides: Partial<IbkrConfig> = {}) {
  const gateway = new FixtureGateway(), db = new Database(":memory:")
  const deps: IbkrDependencies = {
    ...createSqliteIbkrStore(db, config),
    now: () => now,
    transportFactory: () => gateway,
  }
  const adapter = createAdapter({ ...config, ...overrides }, deps)
  const market = createMarketData({ ...config, ...overrides }, deps)
  const close = async () => {
    await Effect.runPromise(adapter.disconnect())
    db.close()
  }
  return { gateway, deps, db, adapter, market, close }
}
async function ticket(
  adapter: BrokerAdapter,
  optionOrder = false,
): Promise<PreparedOrder> {
  const instrument = (await Effect.runPromise(
    adapter.search(
      optionOrder
        ? {
          text: "TEST",
          kind: "option",
          option: {
            underlying: "TEST",
            expiry: "2027-01-15",
            strike: "10",
            right: "call",
          },
          limit: 1,
        }
        : { text: "TEST", kind: "stock", limit: 1 },
    ),
  ))[0]!
  return {
    instrument,
    accountId: config.accountId,
    side: "buy",
    quantity: "1",
    orderType: "limit",
    limitPrice: "10",
    timeInForce: "DAY",
    closeOnly: false,
  }
}

describe("IBKR injected vendor contract", () => {
  test("explicit paper attestation and managed account binding are mandatory", async () => {
    const f = fixture({ paperVerified: false })
    try {
      const program = Effect.flip(f.adapter.connect())
      expect((await Effect.runPromise(program)).code)
        .toBe("AUTH_REQUIRED")
      expect(f.gateway.summaries).toBe(0)
    } finally {
      await f.close()
    }
    const g = fixture()
    g.gateway.accounts = "wrong-account"
    try {
      const program = Effect.flip(g.adapter.connect())
      expect((await Effect.runPromise(program)).code)
        .toBe("PERMISSION")
    } finally {
      await g.close()
    }
  })
  test("account/position snapshots honor end markers and isolate accounts", async () => {
    const f = fixture()
    f.gateway.held = [{ contract: option, quantity: 1, average: 250 }]
    try {
      const account = await Effect.runPromise(f.adapter.account())
      expect(account.equity).toEqual({ amount: "1000", currency: "EUR" })
      const positions = await Effect.runPromise(f.adapter.positions())
      expect(
        positions.map(p => [
          p
            .instrument
            .id,
          p.quantity,
          p.averageCost,
          p.unrealizedPnl,
        ]),
      )
        .toEqual([["202", "1", { amount: "25", currency: "EUR" }, {
          amount: "8",
          currency: "EUR",
        }]])
      expect(f.gateway.released.some(([kind]) => kind === "account")).toBe(true)
    } finally {
      await f.close()
    }
  })
  test("exact option multiplier/currency, delayed review and actual acknowledgement", async () => {
    const f = fixture()
    try {
      const order = await ticket(f.adapter, true),
        preview = await Effect.runPromise(f.adapter.preview(order))
      expect(preview.maximumOutlay).toEqual({ amount: "100", currency: "EUR" })
      expect(preview.quote.mode).toBe("delayed")
      expect(preview.warnings.length).toBeGreaterThan(0)
      const state = await Effect.runPromise(
        f.adapter.submit(order, "option-ticket"),
      )
      await Effect.runPromise(verifyOrderState(state, state))
      expect(state.status).toBe("working")
      expect(state.filledQuantity).toBe("0")
      expect(state.averageFillPrice).toBeNull()
      expect(f.gateway.sent[0]?.contract.conId).toBe(202)
      expect(f.gateway.sent[0]?.order.orderRef).toBe("option-ticket")
      expect(f.gateway.sent[0]?.id).toBeGreaterThanOrEqual(51)
    } finally {
      await f.close()
    }
  })
  test("duplicate dispatch and disconnect-after-send cannot resend", async () => {
    const f = fixture()
    f.gateway.loseAfterSend = true
    try {
      const order = await ticket(f.adapter),
        state = await Effect.runPromise(
          f.adapter.submit(order, "unknown-ticket"),
        )
      expect(state.status).toBe("unknown")
      const repeated = await Effect.runPromise(
        f.adapter.submit(order, "unknown-ticket"),
      )
      expect(repeated.status).toBe("unknown")
      expect(f.gateway.sent.length).toBe(1)
      const observed = await Effect.runPromise(
        reconcileScenario(f.adapter, state),
      )
      expect(observed.status).toBe("unknown")
    } finally {
      await f.close()
    }
  })
  test("execution duplicates/corrections and cancel-fill race preserve quantities", async () => {
    const f = fixture()
    try {
      const input = { ...await ticket(f.adapter), quantity: "2" },
        state = await Effect.runPromise(
          f.adapter.submit(input, "corrected-ticket"),
        )
      const execution: Execution = {
        orderId: Number(state.venueOrderId),
        clientId: 17,
        acctNumber: config.accountId,
        orderRef: state.clientOrderId,
        execId: "trade.01",
        shares: 1,
        price: 9,
        permId: 901,
      }
      f.gateway.emit("execDetails", 0, stock, execution)
      f.gateway.emit("execDetails", 0, stock, execution)
      f.gateway.emit("execDetails", 0, stock, {
        ...execution,
        execId: "trade.02",
        price: 9.5,
      })
      const corrected = await Effect.runPromise(f.adapter.reconcile(state))
      expect(corrected.filledQuantity).toBe("1")
      expect(corrected.averageFillPrice).toEqual({
        amount: "9.5",
        currency: "EUR",
      })
      f.gateway.fillOnCancel = true
      const canceled = await Effect.runPromise(
        f.adapter.cancel(state, "race-cancel"),
      )
      expect(canceled.status).toBe("filled")
      expect(canceled.filledQuantity).toBe("2")
      expect(canceled.remainingQuantity).toBe("0")
      await Effect.runPromise(verifyOrderState(canceled, state))
    } finally {
      await f.close()
    }
  })
  test("frozen market orders and non-roundtripping decimals are rejected before dispatch", async () => {
    const f = fixture()
    f.gateway.mode = 4
    try {
      const order = {
        ...await ticket(f.adapter),
        orderType: "market" as const,
        limitPrice: null,
      }
      const program = Effect
        .flip(f.adapter.submit(order, "market-ticket"))
      expect((await Effect.runPromise(program)).code)
        .toBe("STALE")
      expect(() => number("9007199254740993")).toThrow()
      expect(f.gateway.sent).toEqual([])
    } finally {
      await f.close()
    }
  })
  test("durable allocation binds payload and monotonic IDs across store instances", async () => {
    const f = fixture()
    try {
      const request = {
        accountId: config.accountId,
        clientId: 17,
        clientOrderId: "persisted",
        minimum: 51,
        payloadHash: "hash",
      }
      expect(await f.deps.reserveOrderId(request)).toEqual({
        orderId: 51,
        fresh: true,
      })
      const restored = createSqliteIbkrStore(f.db, config)
      expect(await restored.reserveOrderId(request)).toEqual({
        orderId: 51,
        fresh: false,
      })
      expect(
        await restored.reserveOrderId({ ...request, clientOrderId: "next" }),
      )
        .toEqual({ orderId: 52, fresh: true })
      await expect(
        restored.reserveOrderId({ ...request, payloadHash: "changed" }),
      )
        .rejects
        .toThrow()
    } finally {
      await f.close()
    }
  })
  test("real historical event end marker returns validated bars and tears down", async () => {
    const f = fixture()
    try {
      const history = await Effect.runPromise(
        f.market.history({
          instrument: { venue: "ibkr", id: "101" },
          range: "1d",
          interval: "1h",
        }),
      )
      expect(history.bars).toEqual([{
        at: now - 60_000,
        open: "8",
        high: "11",
        low: "7",
        close: "10",
        volume: "42",
      }])
      expect(history.mode).toBe("unavailable")
      expect(history.volumeUnit).toBe("share")
      expect(f.gateway.released.some(([kind]) => kind === "history")).toBe(true)
    } finally {
      await f.close()
    }
  })
})

test("nextValidId must arrive before account synchronization or allocation", async () => {
  const f = fixture()
  f.gateway.autoId = false
  try {
    const started = once(f.gateway, "fixture-connected")
    const connected = Effect.runPromise(f.adapter.connect())
    await started
    expect(f.gateway.summaries).toBe(0)
    expect(f.gateway.sent).toEqual([])
    f.gateway.emit("nextValidId", 700)
    await connected
    const state = await Effect.runPromise(
      f.adapter.submit(await ticket(f.adapter), "after-handshake"),
    )
    expect(Number(state.venueOrderId)).toBeGreaterThanOrEqual(700)
  } finally {
    await f.close()
  }
})

test("other API clients' working sells consume owned units before a sell review", async () => {
  const f = fixture()
  f.gateway.held = [{ contract: stock, quantity: 2, average: 10 }]
  f.gateway.foreignSellQuantity = 2
  try {
    const order = {
      ...await ticket(f.adapter),
      side: "sell" as const,
      closeOnly: true,
    }
    const program = Effect.flip(f.adapter.preview(order))
    const error = await Effect.runPromise(program)
    expect(error.code).toBe("REJECTED")
    expect(f.gateway.sent).toEqual([])
  } finally {
    await f.close()
  }
})

test("working buys add holdings, so only working sells reserve owned units", async () => {
  const f = fixture()
  f.gateway.held = [{ contract: stock, quantity: 2, average: 10 }]
  try {
    const buy = {
      ...await ticket(f.adapter),
      side: "buy" as const,
      quantity: "5",
    }
    await Effect.runPromise(f.adapter.submit(buy, "working-buy"))
    // Two held units remain sellable even though a five-unit buy is still working.
    await Effect.runPromise(
      f.adapter.preview({
        ...await ticket(f.adapter),
        side: "sell" as const,
        quantity: "2",
        closeOnly: true,
      }),
    )
    // A working sell reserves held units: one remains sellable, two are not.
    await Effect.runPromise(
      f.adapter.submit({
        ...await ticket(f.adapter),
        side: "sell" as const,
        quantity: "1",
        closeOnly: true,
      }, "working-sell"),
    )
    const program = Effect
      .flip(f
        .adapter
        .preview({
          ...await ticket(f.adapter),
          side: "sell" as const,
          quantity: "2",
          closeOnly: true,
        }))
    const error = await Effect.runPromise(program)
    expect(error.code).toBe("REJECTED")
    expect(f.gateway.sent.map(s => s.order.orderRef)).toEqual([
      "working-buy",
      "working-sell",
    ])
  } finally {
    await f.close()
  }
})

test("scanner ranks use real callback metrics and cancel their owned subscriptions", async () => {
  const f = fixture()
  try {
    const data = await Effect.runPromise(
      f.market.discover({
        venue: "ibkr",
        kind: "stock",
        scope: "STK.US.MAJOR",
        metric: "volume",
        window: "session",
        limit: 1,
      }),
    )
    expect(data.items.map(i => [i.instrument.id, i.value, i.unit])).toEqual([[
      "101",
      "500",
      "share",
    ]])
    expect(data.items[0]!.quote?.instrument).toEqual({
      venue: "ibkr",
      id: "101",
    })
    expect(data.universe).toContain("MOST_ACTIVE")
    expect(data.mode).toBe("delayed")
    expect(f.gateway.released.some(([kind]) => kind === "scanner")).toBe(true)
    expect(f.gateway.released.some(([kind]) => kind === "quote")).toBe(true)
  } finally {
    await f.close()
  }
})

function scannerRows(gateway: FixtureGateway, count: number) {
  gateway.reqScannerSubscription = id => {
    for (let rank = 0; rank < count; rank++) {
      gateway.emit(
        "scannerData",
        id,
        rank,
        details({ ...stock, conId: 101 + rank }),
        "",
        "",
        "",
      )
    }
    gateway.emit("scannerDataEnd", id)
  }
  gateway.reqContractDetails = (id, contract) => {
    gateway.emit(
      "contractDetails",
      id,
      details({ ...stock, conId: contract.conId! }),
    )
    gateway.emit("contractDetailsEnd", id)
  }
}

test("scanner samples at most four quotes concurrently and joins every subscription", async () => {
  const f = fixture(), active = new Set<number>()
  let peak = 0
  scannerRows(f.gateway, 5)
  const request = f.gateway.reqMktData.bind(f.gateway),
    cancel = f.gateway.cancelMktData.bind(f.gateway)
  f.gateway.reqMktData = (id, contract, generic, snapshot) => {
    active.add(id)
    peak = Math.max(peak, active.size)
    request(id, contract, generic, snapshot)
  }
  f.gateway.cancelMktData = id => {
    active.delete(id)
    cancel(id)
  }
  try {
    const data = await Effect.runPromise(
      f.market.discover({
        venue: "ibkr",
        kind: "stock",
        scope: "STK.US.MAJOR",
        metric: "volume",
        window: "session",
        limit: 5,
      }),
    )
    expect(data.items).toHaveLength(5)
    expect(data.items.every(item => item.value === "500")).toBe(true)
    expect(peak).toBe(4)
    expect(active.size).toBe(0)
    expect(f.gateway.released.filter(([kind]) => kind === "quote"))
      .toHaveLength(5)
  } finally {
    await f.close()
  }
})

test("scanner quote failure joins its entire batch before returning and never starts another", async () => {
  const f = fixture(), active = new Set<number>()
  let dispatched = 0
  scannerRows(f.gateway, 5)
  const request = f.gateway.reqMktData.bind(f.gateway),
    cancel = f.gateway.cancelMktData.bind(f.gateway)
  f.gateway.reqMktData = (id, contract, generic, snapshot) => {
    active.add(id)
    if (++dispatched === 1) {
      f.gateway.emit("error", new Error("fixture entitlement"), 354, id)
    } else request(id, contract, generic, snapshot)
  }
  f.gateway.cancelMktData = id => {
    active.delete(id)
    cancel(id)
  }
  try {
    const program = Effect
      .flip(f
        .market
        .discover({
          venue: "ibkr",
          kind: "stock",
          scope: "STK.US.MAJOR",
          metric: "volume",
          window: "session",
          limit: 5,
        }))
    const error = await Effect.runPromise(program)
    expect(error.code).toBe("PERMISSION")
    expect(dispatched).toBe(4)
    expect(active.size).toBe(0)
    expect(f.gateway.released.filter(([kind]) => kind === "quote"))
      .toHaveLength(4)
    expect(f.gateway.listenerCount("tickPrice")).toBe(0)
  } finally {
    await f.close()
  }
})

test("scanner interruption joins every active quote and stops further batches", async () => {
  const f = fixture(), active = new Set<number>()
  scannerRows(f.gateway, 5)
  const cancel = f.gateway.cancelMktData.bind(f.gateway)
  f.gateway.reqMktData = id => {
    active.add(id)
    if (active.size === 4) f.gateway.emit("fixture-batch-started")
  }
  f.gateway.cancelMktData = id => {
    active.delete(id)
    cancel(id)
  }
  try {
    const started = once(f.gateway, "fixture-batch-started"),
      controller = new AbortController()
    const interrupted = Effect
      .runPromise(
        f.market.discover({
          venue: "ibkr",
          kind: "stock",
          scope: "STK.US.MAJOR",
          metric: "volume",
          window: "session",
          limit: 5,
        }),
        { signal: controller.signal },
      )
      .then(() => false, () => true)
    await started
    controller.abort()
    expect(await interrupted).toBe(true)
    expect(active.size).toBe(0)
    expect(f.gateway.released.filter(([kind]) => kind === "quote"))
      .toHaveLength(4)
    expect(f.gateway.listenerCount("tickPrice")).toBe(0)
  } finally {
    await f.close()
  }
})

test("scanner sampling deadline never fabricates absent metrics", async () => {
  const f = fixture()
  f.gateway.reqMktData = id => {
    f.gateway.emit("marketDataType", id, 3)
    f.gateway.emit("tickPrice", id, 4, 10)
  }
  try {
    const program = Effect
      .flip(f
        .market
        .discover({
          venue: "ibkr",
          kind: "stock",
          scope: "STK.US.MAJOR",
          metric: "volume",
          window: "session",
          limit: 1,
        }))
    const error = await Effect.runPromise(program)
    expect(error.code).toBe("NO_DATA")
    expect(f.gateway.released.filter(([kind]) => kind === "quote"))
      .toHaveLength(1)
  } finally {
    await f.close()
  }
})

test("missing entitlement and missing history end marker never become fabricated results", async () => {
  const f = fixture()
  try {
    await Effect.runPromise(f.adapter.connect())
    f.gateway.reqMktData = id => {
      f.gateway.emit("error", new Error("fixture entitlement failure"), 354, id)
    }
    const program = Effect
      .flip(f.adapter.quote({ venue: "ibkr", id: "101" }))
    expect((await Effect.runPromise(program)).code)
      .toBe("PERMISSION")
    f.gateway.reqHistoricalData = id => {
      f.gateway.emit(
        "historicalData",
        id,
        String((now - 60_000) / 1000),
        8,
        11,
        7,
        10,
        42,
      )
    }
    const history = Effect
      .flip(f
        .market
        .history({
          instrument: { venue: "ibkr", id: "101" },
          range: "1d",
          interval: "1h",
        }))
    expect((await Effect.runPromise(history)).code)
      .toBe("TRANSPORT")
    expect(f.gateway.released.some(([kind]) => kind === "history")).toBe(true)
  } finally {
    await f.close()
  }
})

test("restart and broker daily history gap retain UNKNOWN instead of releasing a reservation", async () => {
  const f = fixture()
  let restored: BrokerAdapter | undefined
  try {
    const state = await Effect.runPromise(
      f.adapter.submit(await ticket(f.adapter), "restart-gap"),
    )
    await Effect.runPromise(f.adapter.disconnect())
    f.gateway.sent = []
    restored = createAdapter(config, { ...f.deps })
    const observed = await Effect.runPromise(reconcileScenario(restored, state))
    expect(observed.status).toBe("unknown")
    expect(observed.filledQuantity).toBe("0")
    const repeated = await Effect.runPromise(
      restored.submit(await ticket(restored), "restart-gap"),
    )
    expect(repeated.status).toBe("unknown")
    expect(f.gateway.sent).toEqual([])
  } finally {
    if (restored) await Effect.runPromise(restored.disconnect())
    await f.close()
  }
})

test("account readiness waits for the summary end marker", async () => {
  const f = fixture()
  try {
    f.gateway.reqAccountSummary = id => {
      f.gateway.emit(
        "accountSummary",
        id,
        config.accountId,
        "NetLiquidation",
        "1000",
        "EUR",
      )
      f.gateway.emit("fixture-summary-started", id)
    }
    const started = once(f.gateway, "fixture-summary-started")
    let ready = false
    const connected = Effect.runPromise(f.adapter.connect()).then(() => {
      ready = true
    })
    const [id] = await started
    expect(ready).toBe(false)
    f.gateway.emit("accountSummaryEnd", id)
    await connected
    expect(ready).toBe(true)
  } finally {
    await f.close()
  }
})

test("canceling a partially-filled order preserves its actual fill and unfilled remainder", async () => {
  const f = fixture()
  try {
    const state = await Effect.runPromise(
      f.adapter.submit({
        ...await ticket(f.adapter),
        quantity: "2",
      }, "partial-cancel"),
    )
    f.gateway.cancelOrder = id => {
      f.gateway.emit("orderStatus", id, "Cancelled", 1, 1, 9.5, 901, 0, 9.5, 17)
    }
    const canceled = await Effect.runPromise(
      f.adapter.cancel(state, "cancel-partial"),
    )
    expect(canceled.status).toBe("canceled")
    expect(canceled.filledQuantity).toBe("1")
    expect(canceled.remainingQuantity).toBe("1")
    expect(canceled.averageFillPrice).toEqual({
      amount: "9.5",
      currency: "EUR",
    })
    await Effect.runPromise(verifyOrderState(canceled, state))
  } finally {
    await f.close()
  }
})

test("reconnected Gateway account mismatch disables reads and never sends", async () => {
  const f = fixture()
  try {
    await Effect.runPromise(f.adapter.connect())
    f.gateway.accounts = "different-account"
    f.gateway.emit("disconnected")
    const program = Effect.flip(f.adapter.account())
    expect((await Effect.runPromise(program)).code)
      .toBe("PERMISSION")
    expect(f.gateway.sent).toEqual([])
  } finally {
    await f.close()
  }
})

test("Effect interruption cancels the owned market subscription without waiting for a timeout", async () => {
  const f = fixture()
  try {
    await Effect.runPromise(f.adapter.connect())
    f.gateway.reqMktData = id => {
      f.gateway.emit("fixture-quote-started", id)
    }
    const started = once(f.gateway, "fixture-quote-started"),
      controller = new AbortController()
    const interrupted = Effect
      .runPromise(f.adapter.quote({ venue: "ibkr", id: "101" }), {
        signal: controller.signal,
      })
      .then(() => false, () => true)
    const [id] = await started
    controller.abort()
    expect(await interrupted).toBe(true)
    expect(f.gateway.released).toContainEqual(["quote", id])
  } finally {
    await f.close()
  }
})

test("ambiguous contract and option-chain queries are refused, never guessed", async () => {
  const f = fixture()
  try {
    f.gateway.reqContractDetails = (id, contract) => {
      f.gateway.emit("contractDetails", id, details(contract))
      f.gateway.emit(
        "contractDetails",
        id,
        details({ ...stock, conId: 999, localSymbol: "TEST2" }),
      )
      f.gateway.emit("contractDetailsEnd", id)
    }
    const program = Effect
      .flip(f.adapter.search({ text: "TEST", kind: "stock", limit: 5 }))
    expect((await Effect.runPromise(program)).code)
      .toBe("NO_DATA")
    expect(f.gateway.sent).toEqual([])
  } finally {
    await f.close()
  }
  const g = fixture()
  try {
    g.gateway.reqSecDefOptParams = id => {
      g.gateway.emit(
        "securityDefinitionOptionParameter",
        id,
        "SMART",
        101,
        "TEST",
        "10",
        ["20270115"],
        [10],
      )
      g.gateway.emit(
        "securityDefinitionOptionParameter",
        id,
        "SMART",
        101,
        "TESTW",
        "10",
        ["20270115"],
        [10],
      )
      g.gateway.emit("securityDefinitionOptionParameterEnd", id)
    }
    const program = Effect
      .flip(g
        .market
        .discover({
          venue: "ibkr",
          kind: "option",
          scope: "SMART",
          metric: "volume",
          window: "session",
          limit: 4,
          underlying: "TEST",
          expiry: "2027-01-15",
        }))
    const error = await Effect.runPromise(program)
    expect(error.code).toBe("NO_DATA")
    expect(g.gateway.sent).toEqual([])
  } finally {
    await g.close()
  }
})

test("entitled option positions surface greeks through the metric subscription", async () => {
  const f = fixture()
  f.gateway.held = [{ contract: option, quantity: 1, average: 250 }]
  try {
    const requests: Array<string | null> = []
    const original = f.gateway.reqMktData.bind(f.gateway)
    f.gateway.reqMktData = (id, contract, generic, snapshot) => {
      requests.push(generic)
      original(id, contract, generic, snapshot)
    }
    const positions = await Effect.runPromise(f.adapter.positions())
    expect(requests).toContain("100,101")
    expect(positions[0]!.greeks).toMatchObject({
      delta: "0.5",
      gamma: "0.1",
      vega: "0.2",
      theta: "-0.1",
    })
  } finally {
    await f.close()
  }
})

test("shared behavior contract: ack, fill/cancel conservation, unknown recovery and pre-send gates", async () => {
  const f = fixture()
  try {
    await Effect.runPromise(f.adapter.connect())
    const instrument = (await Effect
      .runPromise(f
        .adapter
        .search({ text: "TEST", kind: "stock", limit: 1 })))[0]!
    let executions = 0
    const requestedOf = (venueOrderId: string) =>
      f
        .gateway
        .sent
        .find(row => String(row.id) === venueOrderId)
        ?.order
        .totalQuantity ?? 0
    await behaviorContract({
      instrument,
      accountId: config.accountId,
      clientOrderId: suffix => `suite${suffix}`,
      prepare: async () => ({
        instrument,
        accountId: config.accountId,
        side: "buy",
        quantity: "2",
        orderType: "limit",
        limitPrice: "10",
        timeInForce: "DAY",
        closeOnly: false,
      }),
      submit: (order, clientOrderId) =>
        Effect.runPromise(f.adapter.submit(order, clientOrderId)),
      cancel: (ref, cancelRequestId) =>
        Effect.runPromise(f.adapter.cancel(ref, cancelRequestId)),
      reconcile: ref => Effect.runPromise(f.adapter.reconcile(ref)),
      venueAccept: clientOrderId => {
        const row = f.gateway.sent.find(item =>
          item.order.orderRef === clientOrderId
        )
        if (!row) {
          throw new Error(`fixture order ${clientOrderId} was never accepted`)
        }
        return String(row.id)
      },
      venueFill: (venueOrderId, quantity, price) => {
        executions++
        f.gateway.emit("execDetails", 0, stock, {
          orderId: Number(venueOrderId),
          clientId: config.clientId,
          acctNumber: config.accountId,
          orderRef: f
            .gateway
            .sent
            .find(row => String(row.id) === venueOrderId)
            ?.order
            .orderRef,
          execId: `suite-${executions}`,
          shares: Number(quantity),
          price: Number(price),
          permId: 901,
        })
      },
      venueCancel: (venueOrderId, filledQuantity, price) => {
        const row = f.gateway.sent.find(item =>
          String(item.id) === venueOrderId
        )
        if (!row) throw new Error("fixture cancel targeted an unknown order")
        const average = price === null ? 0 : Number(price)
        f.gateway.cancelOrder = id => {
          f.gateway.emit(
            "orderStatus",
            id,
            "Cancelled",
            Number(filledQuantity),
            requestedOf(venueOrderId) - Number(filledQuantity),
            average,
            901,
            0,
            average,
            config.clientId,
          )
        }
      },
      breakTransport: () => {
        f.gateway.loseAfterSend = true
      },
      restoreTransport: () => {
        f.gateway.loseAfterSend = false
      },
      setStale: () => {
        f.gateway.mode = 4
      },
      setFresh: () => {
        f.gateway.mode = 3
      },
      submissions: () => f.gateway.sent.length,
    })
  } finally {
    await f.close()
  }
})
