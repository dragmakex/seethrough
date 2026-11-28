// Reconnect backoff and login-state timers are process-boundary resources owned by this session.
/** @effect-diagnostics globalTimers:skip-file */
import {
  type Account,
  AdapterError,
  type Instrument,
  type InstrumentRef,
  type OrderState,
  type Position,
  type Quote,
  type SearchQuery,
} from "@heads-up/contracts"
import {
  type Contract,
  type ContractDescription,
  type ContractDetails,
  type Execution,
  IBApi,
  OptionType,
  type Order,
  type OrderState as VendorOrderState,
  SecType,
} from "@stoqey/ib"
import * as Array from "effect/Array"
import * as Schema from "effect/Schema"
import {
  brokerError,
  dec,
  decimal,
  fail,
  normalizeError,
  nullable,
  number,
} from "./decimal"
import { marketOpen } from "./hours"
import type {
  IbkrConfig,
  IbkrDependencies,
  IbkrTransport,
  JournalEntry,
} from "./types"

// Vendor EventEmitter callbacks are decoded by the owning request before crossing the domain boundary.
type Listener = (...args: unknown[]) => void
export type Qualified = {
  instrument: Instrument
  details: ContractDetails
  contract: Contract
}
type Tracked = {
  state: OrderState
  permId: number | null
  executions: Map<string, Execution>
  currency?: string
  action?: "BUY" | "SELL" | undefined
}
export class Session {
  transport!: IbkrTransport
  ready = false
  nextOrderId = 0
  readonly qualified = new Map<string, Qualified>()
  readonly tracked = new Map<number, Tracked>()
  readonly externalSellReservations = new Map<
    string,
    { instrumentId: string; quantity: string }
  >()
  readonly now: () => number
  private reqId = 1_000_000
  private opening: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private persistence: Promise<void> = Promise.resolve()
  private storageFailure: unknown = null
  private pending = new Set<(error: AdapterError) => void>()
  private listeners: Array<[string, Listener]> = []
  private stopping = false
  private reconnecting = false
  private reconnectTimer: NodeJS.Timeout | undefined
  private reconnectWake: (() => void) | null = null
  private signal: AbortSignal | null = null
  scoped<A>(signal: AbortSignal, task: () => Promise<A>): Promise<A> {
    // Serialize the vendor promise lifetime, retaining its abort signal through owned request cleanup.
    // @effect-diagnostics-next-line asyncFunction:off
    return this.serial(async () => {
      if (signal.aborted) {
        throw fail(
          "TRANSPORT",
          "IBKR operation interrupted before dispatch",
          "not_sent",
        )
      }
      this.signal = signal
      try {
        return await task()
      } finally {
        this.signal = null
      }
    })
  }
  constructor(readonly config: IbkrConfig, readonly deps: IbkrDependencies) {
    this.now = deps.now ?? Date.now
  }
  id() {
    return this.reqId++
  }
  serial<A>(task: () => Promise<A>): Promise<A> {
    const result = this.queue.then(task, task)
    this.queue = result.catch(() => undefined)
    return result
  }
  request<A>(
    id: number | null,
    setup: (
      on: <Args extends unknown[]>(
        event: string,
        listener: (...args: Args) => void,
      ) => void,
      resolve: (value: A) => void,
      reject: (error: unknown) => void,
    ) => void,
    cancel: () => void = () => {},
  ): Promise<A> {
    // ES2022 package target has no Promise.withResolvers declaration.
    // EventEmitter callback-to-promise adapter; finish always detaches listeners and cancels resources.
    // @effect-diagnostics-next-line newPromise:off
    return new Promise<A>((resolve, reject) => {
      const handlers: Array<[string, Listener]> = []
      let done = false
      const finish = (error: unknown, value?: A) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.pending.delete(abort)
        signal?.removeEventListener("abort", interrupted)
        for (const [event, handler] of handlers) {
          this.transport.off(event, handler)
        }
        try {
          cancel()
        } catch { /* Socket already closed. */ }
        if (error) reject(normalizeError(error))
        else resolve(value as A)
      }
      const abort = (error: AdapterError) => finish(error)
      const signal = this.signal
      const interrupted = () =>
        finish(fail("TRANSPORT", "IBKR operation interrupted", "unknown"))
      // Native deadline is owned by this callback request and cleared on every terminal path.
      const timer = setTimeout(
        () => finish(fail("TRANSPORT", "IBKR request timed out")),
        this.config.timeoutMs ?? 12_000,
      )
      this.pending.add(abort)
      signal?.addEventListener("abort", interrupted, { once: true })
      const on = <Args extends unknown[]>(
        event: string,
        handler: (...args: Args) => void,
      ) => {
        // Installed vendor declarations supply the callback tuples; this bridge catches callback exceptions.
        const typed = handler as unknown as Listener
        const safe: Listener = (...args) => {
          try {
            typed(...args)
          } catch (error) {
            finish(error)
          }
        }
        handlers.push([event, safe])
        this.transport.on(event, safe)
      }
      on("error", (first: unknown, code?: number, third?: unknown) => {
        // Controller.emitError in 1.6.15 emits (Error, code, reqId), despite the legacy numeric overload.
        const requestId = typeof first === "number"
          ? first
          : typeof third === "number"
          ? third
          : -1
        if (code === undefined) {
          return finish(fail("TRANSPORT", "IBKR socket error"))
        }
        if ([2104, 2106, 2107, 2108, 2158, 10090, 10167].includes(code)) return
        if (
          (id !== null && requestId === id) || (id === null && requestId < 0)
        ) finish(brokerError(code))
      })
      if (signal?.aborted) interrupted()
      else {try {
          setup(on, value => finish(null, value), error => finish(error))
        } catch (error) {
          finish(error)
        }}
    })
  }
  private listen<Args extends unknown[]>(
    event: string,
    handler: (...args: Args) => void,
  ) {
    const typed = handler as unknown as Listener
    const safe: Listener = (...args) => {
      try {
        typed(...args)
      } catch (error) {
        this.storageFailure = error
        this.ready = false
      }
    }
    this.listeners.push([event, safe])
    this.transport.on(event, safe)
  }
  // Vendor connection promise shared by callers until socket/account synchronization completes.
  // @effect-diagnostics-next-line asyncFunction:off
  async connect(): Promise<void> {
    if (this.ready && !this.storageFailure) return
    if (this.opening) return this.opening
    this.opening = this.open().finally(() => {
      this.opening = null
    })
    return this.opening
  }
  // Socket handshake and durable journal load form the external session acquisition boundary.
  // @effect-diagnostics-next-line asyncFunction:off
  private async open(): Promise<void> {
    const c = this.config
    if (
      c.paperVerified !== true || c.readWriteVerified !== true || !c
        .accountId
    ) {
      throw fail(
        "AUTH_REQUIRED",
        "Verify the exact PAPER account and read/write Gateway settings",
      )
    }
    if (
      !c.host || !Number.isInteger(c.port) || c
          .port < 1 || c
          .port > 65535 || !Number
        .isInteger(c.clientId) || c
          .clientId < 1
    ) throw fail("AUTH_REQUIRED", "Invalid private Gateway configuration")
    if (
      (c.timeoutMs !== undefined && (!Number
        .isInteger(c.timeoutMs) || c
            .timeoutMs < 10 || c
            .timeoutMs > 30_000)) || (c
              .reconnectAttempts !== undefined && (!Number
            .isInteger(c.reconnectAttempts) || c
                .reconnectAttempts < 0 || c
                .reconnectAttempts > 5))
    ) {
      throw fail(
        "AUTH_REQUIRED",
        "Invalid bounded Gateway timeout/reconnect configuration",
      )
    }
    if (
      c.marketDataType !== undefined && ![1, 2, 3, 4].includes(c.marketDataType)
    ) {
      throw fail(
        "AUTH_REQUIRED",
        "Invalid market-data type; expected 1 live, 2 frozen, 3 delayed or 4 delayed-frozen",
      )
    }
    this.stopping = false
    if (this.transport) {
      for (const [event, listener] of this.listeners) {
        this.transport.off(event, listener)
      }
      this.listeners = []
      this.transport.disconnect()
    }
    this.qualified.clear()
    this.transport = this.deps.transportFactory
      ? this.deps.transportFactory(c)
      : new IBApi({ host: c.host, port: c.port, clientId: c.clientId })
    const entries = await this.deps.journal.load()
    for (const entry of entries) {
      if (
        entry.state.accountId !== c.accountId || entry.state.venue !== "ibkr"
      ) throw fail("PERMISSION", "Journal account binding mismatch")
      const id = Number(entry.state.venueOrderId)
      if (!Number.isSafeInteger(id) || id < 0) {
        throw fail("NO_DATA", "Invalid durable broker ID")
      }
      const state: OrderState = ["filled", "canceled", "rejected"]
          .includes(entry.state.status)
        ? entry.state
        : {
          ...entry.state,
          status: "unknown",
          reason: "Restart requires genuine broker reconciliation",
        }
      this.tracked.set(id, {
        state,
        permId: entry.permId,
        executions: new Map(entry.executions.map(e => [e.execId!, e])),
        action: entry.action,
      })
      this.nextOrderId = Math.max(this.nextOrderId, id + 1)
    }
    this.listen(
      "openOrder",
      (id: number, contract: Contract, order: Order, state: VendorOrderState) =>
        this.observeOrder(id, contract, order, state),
    )
    this.listen(
      "completedOrder",
      (contract: Contract, order: Order, state: VendorOrderState) => {
        if (order.orderId !== undefined) {
          this.observeOrder(
            order.orderId,
            contract,
            order,
            state,
          )
        }
      },
    )
    this.listen(
      "orderStatus",
      (
        id: number,
        status: string,
        filled: number,
        remaining: number,
        average: number,
        permId?: number,
        _parent?: number,
        _last?: number,
        clientId?: number,
      ) => {
        if (clientId !== undefined && clientId !== c.clientId) return
        this.observeStatus(id, status, filled, remaining, average, permId)
      },
    )
    this.listen(
      "execDetails",
      (_id: number, _contract: Contract, execution: Execution) =>
        this.observeExecution(execution),
    )
    this.listen("error", (first: unknown, code?: number, third?: unknown) => {
      const requestId = typeof first === "number"
        ? first
        : typeof third === "number"
        ? third
        : -1
      if (code !== undefined && [1100, 1300, 502, 504].includes(code)) {
        this.lost()
      }
      if (code === 201) {
        const item = this.tracked.get(requestId)
        if (item) {
          item.state = {
            ...item.state,
            status: "rejected",
            reason: "IBKR rejected the order",
            updatedAt: this.now(),
          }
          this.persist(item)
        }
      }
    })
    this.listen("disconnected", () => this.lost())
    this.listen("connectionClosed", () => this.lost())
    try {
      await this.request<void>(null, (on, resolve, reject) => {
        let ids = false, account = false
        const finish = () => {
          if (ids && account) resolve()
        }
        on("nextValidId", (id: number) => {
          if (!Number.isSafeInteger(id) || id < 0) {
            return reject(fail("NO_DATA", "Invalid nextValidId"))
          }
          this.nextOrderId = Math.max(this.nextOrderId, id)
          ids = true
          finish()
        })
        on("managedAccounts", (accounts: string) => {
          if (!accounts.split(",").map(a => a.trim()).includes(c.accountId)) {
            return reject(
              fail(
                "PERMISSION",
                "Configured PAPER account is not managed by this session",
              ),
            )
          }
          account = true
          finish()
        })
        this.transport.connect()
        this.transport.reqManagedAccts()
        this.transport.reqIds(1)
      })
      this.transport.reqMarketDataType(c.marketDataType ?? 3)
      await this.accountSnapshot()
      await this.positionSnapshot()
      await this.orderSnapshot()
      await this.flush()
      this.ready = true
    } catch (error) {
      this.ready = false
      this.transport.disconnect()
      throw error
    }
  }
  private lost() {
    this.ready = false
    for (const abort of Array.fromIterable(this.pending)) {
      abort(fail("TRANSPORT", "Gateway connection lost", "unknown"))
    }
    for (const item of this.tracked.values()) {
      if (!["filled", "canceled", "rejected"].includes(item.state.status)) {
        item.state = {
          ...item.state,
          status: "unknown",
          reason: "Connection lost; reconciliation required",
          updatedAt: this.now(),
        }
        this.persist(item)
      }
    }
    if (this.stopping || this.reconnecting) return
    this.reconnecting = true
    // Bounded socket reconnection is an external transport lifecycle, never a mutation replay.
    // @effect-diagnostics-next-line asyncFunction:off
    void (async () => {
      for (
        let attempt = 0;
        attempt < Math.min(this.config.reconnectAttempts ?? 3, 5) && !this
          .stopping;
        attempt++
      ) {
        // Native reconnect wakeup must also be cancelable by disconnect.
        // @effect-diagnostics-next-line newPromise:off
        await new Promise<void>(resolve => {
          this.reconnectWake = resolve
          this.reconnectTimer = setTimeout(() => {
            this.reconnectWake = null
            this.reconnectTimer = undefined
            resolve()
          }, Math.min(500 * 2 ** attempt, 4000))
        })
        if (this.stopping) break
        try {
          await this.connect()
          break
        } catch { /* Bounded retries only re-read; never replay mutations. */ }
      }
      this.reconnecting = false
    })()
  }
  // Release vendor listeners/socket and await outstanding durable commits.
  // @effect-diagnostics-next-line asyncFunction:off
  async disconnect() {
    this.stopping = true
    this.ready = false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.reconnectWake?.()
    this.reconnectWake = null
    for (const abort of Array.fromIterable(this.pending)) {
      abort(fail("TRANSPORT", "Gateway session closed", "unknown"))
    }
    if (this.transport) {
      for (const [event, listener] of this.listeners) {
        this.transport.off(event, listener)
      }
      this.listeners = []
      this.transport.disconnect()
    }
    await this.flush()
  }
  persist(item: Tracked) {
    const entry: JournalEntry = {
      state: { ...item.state },
      permId: item.permId,
      executions: [...item.executions.values()],
      action: item.action,
    }
    this.persistence = this
      .persistence
      .then(() => this.deps.journal.save(entry))
      .catch(error => {
        this.storageFailure = error
        this.ready = false
      })
  }
  // Await the injected durable-storage promise before exposing a broker outcome.
  // @effect-diagnostics-next-line asyncFunction:off
  async flush() {
    await this.persistence
    if (this.storageFailure) {
      throw normalizeError(this.storageFailure, "unknown")
    }
  }
  private observeOrder(
    id: number,
    contract: Contract,
    order: Order,
    vendor: VendorOrderState,
  ) {
    this.nextOrderId = Math.max(this.nextOrderId, id + 1)
    if (
      order.account === this.config.accountId
      && order.clientId !== this.config.clientId
      && contract.conId
      && order.totalQuantity
      && order.action === "SELL"
    ) {
      const quantity = dec(decimal(order.totalQuantity)).minus(
        decimal(order.filledQuantity ?? 0),
      )
      if (quantity.gt(0)) {
        this.externalSellReservations.set(`${order.clientId}:${id}`, {
          instrumentId: String(
            contract.conId,
          ),
          quantity: quantity.toFixed(),
        })
      }
    }
    if (
      order.account !== this.config.accountId
      || order.clientId !== this.config.clientId
      || !order.orderRef
      || !contract.conId
      || !order.totalQuantity
    ) return
    let item = this.tracked.get(id)
    if (
      item && (item.state.clientOrderId !== order.orderRef || item
            .state
            .instrument
            .id !== String(contract.conId))
    ) throw fail("PERMISSION", "Broker order identity changed")
    if (!item) {
      item = {
        state: {
          venue: "ibkr",
          accountId: this.config.accountId,
          instrument: { venue: "ibkr", id: String(contract.conId) },
          clientOrderId: order.orderRef,
          venueOrderId: String(id),
          requestedQuantity: decimal(order.totalQuantity),
          filledQuantity: "0",
          remainingQuantity: decimal(order.totalQuantity),
          averageFillPrice: null,
          status: "unknown",
          updatedAt: this.now(),
          reason: null,
        },
        permId: order.permId ?? null,
        executions: new Map(),
      }
      this.tracked.set(id, item)
    }
    if (order.action === "BUY" || order.action === "SELL") {
      item.action = order.action
    }
    if (contract.currency) item.currency = contract.currency
    const filled = order.filledQuantity ?? Number(item.state.filledQuantity)
    this.observeStatus(
      id,
      vendor.completedStatus ?? vendor.status,
      filled,
      dec(item.state.requestedQuantity).minus(filled).toNumber(),
      item.state.averageFillPrice
        ? Number(item.state.averageFillPrice.amount)
        : 0,
      order.permId,
    )
  }
  observeStatus(
    id: number,
    status: string,
    filled: number,
    remaining: number,
    average: number,
    permId?: number,
  ) {
    this.nextOrderId = Math.max(this.nextOrderId, id + 1)
    const item = this.tracked.get(id)
    if (!item) return
    if (
      filled < 0 || remaining < 0 || !dec(filled)
        .plus(remaining)
        .eq(item.state.requestedQuantity)
    ) throw fail("NO_DATA", "Broker order quantities are inconsistent")
    if (dec(filled).lt(item.state.filledQuantity)) return // stale duplicate status must not erase fills
    const mapped = status === "Filled"
      ? "filled"
      : ["Cancelled", "ApiCancelled"].includes(status)
      ? "canceled"
      : status === "PendingCancel"
      ? "cancel_pending"
      : status === "Inactive"
      ? "rejected"
      : ["Submitted", "PreSubmitted"].includes(status)
      ? filled > 0 ? "partial" : "working"
      : status === "PendingSubmit"
      ? "submitting"
      : "unknown"
    if (
      ["filled", "canceled"].includes(item.state.status)
      && !["filled", "canceled"].includes(mapped)
    ) return
    const currency =
      this.qualified.get(item.state.instrument.id)?.instrument.priceCurrency
        ?? item.currency
        ?? item.state.averageFillPrice?.currency
    item.permId = permId ?? item.permId
    const reason = status === "PreSubmitted"
      ? "Broker-held order; not a fill"
      : status === "Inactive"
      ? "Broker reported Inactive"
      : null
    item.state = {
      ...item.state,
      status: remaining === 0 && filled > 0 ? "filled" : mapped,
      filledQuantity: decimal(filled),
      remainingQuantity: decimal(remaining),
      averageFillPrice: filled > 0 && average > 0 && currency
        ? { amount: decimal(average), currency }
        : item.state.averageFillPrice,
      reason,
      updatedAt: this.now(),
    }
    this.persist(item)
  }
  private observeExecution(execution: Execution) {
    if (
      execution.acctNumber !== this.config.accountId
      || execution.clientId !== this.config.clientId
      || !execution.execId
      || execution.orderId === undefined
    ) return
    const item = this.tracked.get(execution.orderId)
    if (!item || execution.orderRef !== item.state.clientOrderId) return
    const family = execution.execId.replace(/\.\d+$/, "")
    const revision = Number(execution.execId.split(".").at(-1))
    for (const [id] of item.executions) {
      if (id.replace(/\.\d+$/, "") === family) {
        if (Number(id.split(".").at(-1)) >= revision) return
        item.executions.delete(id)
      }
    }
    if (
      execution.shares === undefined
      || execution.price === undefined
      || execution.shares < 0
      || execution.price < 0
    ) throw fail("NO_DATA", "Incomplete execution")
    item.executions.set(execution.execId, execution)
    let quantity = dec(0), value = dec(0)
    for (const e of item.executions.values()) {
      quantity = quantity.plus(decimal(e.shares!))
      value = value.plus(dec(decimal(e.shares!)).mul(decimal(e.price!)))
    }
    if (quantity.gt(item.state.requestedQuantity)) {
      throw fail("NO_DATA", "Executions exceed requested quantity")
    }
    const currency =
      this.qualified.get(item.state.instrument.id)?.instrument.priceCurrency
        ?? item.currency
        ?? item.state.averageFillPrice?.currency
    item.permId = execution.permId ?? item.permId
    const remaining = dec(item.state.requestedQuantity).minus(quantity)
    const reportedAverage = execution.avgPrice !== undefined
        && execution.cumQty !== undefined
        && quantity.eq(execution.cumQty)
      ? nullable(execution.avgPrice)
      : null
    const average = quantity.gt(0)
      ? reportedAverage
        ?? decimal(value.div(quantity).toDecimalPlaces(32).toFixed())
      : null
    const correctedTerminal = item.state.status === "filled" && remaining.gt(0)
    item.state = {
      ...item.state,
      filledQuantity: decimal(quantity.toFixed()),
      remainingQuantity: decimal(remaining.toFixed()),
      averageFillPrice: average !== null && currency
        ? { amount: average, currency }
        : null,
      status: remaining.isZero()
        ? "filled"
        : item.state.status === "canceled"
        ? "canceled"
        : correctedTerminal
        ? "unknown"
        : quantity.gt(0)
        ? "partial"
        : "unknown",
      reason: correctedTerminal
        ? "Execution correction requires terminal-state reconciliation"
        : item.state.reason,
      updatedAt: this.now(),
    }
    this.persist(item)
  }
  // Exact contract qualification decodes the vendor's callback result and end marker.
  // @effect-diagnostics-next-line asyncFunction:off
  async qualify(contract: Contract): Promise<Qualified> {
    if (contract.conId && this.qualified.has(String(contract.conId))) {
      return this.qualified.get(String(contract.conId))!
    }
    const id = this.id(), matches: ContractDetails[] = []
    await this.request<void>(id, (on, resolve) => {
      on("contractDetails", (req: number, details: ContractDetails) => {
        if (req === id) {
          if (matches.length >= 32) {
            throw fail("UNSUPPORTED", "Ambiguous contract query")
          }
          matches.push(details)
        }
      })
      on("contractDetailsEnd", (req: number) => {
        if (req === id) resolve()
      })
      this.transport.reqContractDetails(id, contract)
    })
    const distinct = [
      ...new Map(matches.map(d => [d.contract.conId, d])).values(),
    ]
    if (distinct.length !== 1) {
      throw fail(
        "NO_DATA",
        distinct.length
          ? "Contract is ambiguous; specify exact native terms"
          : "No qualified contract",
      )
    }
    const d = distinct[0]!, c = d.contract
    if (
      !c.conId || !Number.isSafeInteger(c.conId) || !c
        .symbol || !c
        .currency || !c
        .exchange || ![
        SecType.STK,
        SecType.OPT,
      ]
        .includes(c.secType!)
    ) throw fail("UNSUPPORTED", "Incomplete stock/option metadata")
    if (!d.minTick || d.minTick <= 0) {
      throw fail("NO_DATA", "Broker tick metadata unavailable")
    }
    const option = c.secType === SecType.OPT
    const expiry = d.realExpirationDate ?? c.lastTradeDateOrContractMonth
    if (
      option && (!expiry || !/^\d{8}$/
        .test(expiry) || !c
        .strike || !c
        .multiplier || !d
        .underSymbol || !["C", "P", "CALL", "PUT"]
        .includes(c.right ?? ""))
    ) throw fail("NO_DATA", "Incomplete exact option terms")
    const types = (d.orderTypes ?? "").split(",")
    const instrument: Instrument = {
      venue: "ibkr",
      id: String(c.conId),
      symbol: c.localSymbol ?? c.symbol,
      name: d.longName ?? c.localSymbol ?? c.symbol,
      kind: option ? "option" : "stock",
      quantityUnit: option ? "contract" : "share",
      priceCurrency: c.currency,
      settlementCurrency: c.currency,
      tickSize: decimal(d.minTick),
      lotSize: decimal(
        d.sizeIncrement && d.sizeIncrement > 0 ? d.sizeIncrement : 1,
      ),
      minQuantity: decimal(d.minSize && d.minSize > 0 ? d.minSize : 1),
      contractValue: option ? decimal(c.multiplier!) : "1",
      contractValueCurrency: c.currency,
      option: option
        ? {
          underlying: d.underSymbol!,
          expiry: `${expiry!.slice(0, 4)}-${expiry!.slice(4, 6)}-${
            expiry!.slice(6, 8)
          }`,
          strike: decimal(c.strike!),
          right: ["C", "CALL"].includes(c.right!) ? "call" : "put",
        }
        : null,
      orderTypes: [
        ...(types.includes("MKT") ? ["market" as const] : []),
        ...(types.includes("LMT") ? ["limit" as const] : []),
      ],
    }
    const result = { instrument, details: d, contract: c }
    this.qualified.set(instrument.id, result)
    return result
  }
  resolve(ref: InstrumentRef) {
    if (
      ref.venue !== "ibkr" || !/^[1-9]\d*$/.test(ref.id) || !Number
        .isSafeInteger(Number(ref.id))
    ) return Promise.reject(fail("UNSUPPORTED", "Expected an IBKR conId"))
    return this.qualify({ conId: Number(ref.id), exchange: "SMART" })
  }
  // Vendor symbol and option-chain requests are bounded and owned by the session scope.
  // @effect-diagnostics-next-line asyncFunction:off
  async search(query: SearchQuery): Promise<ReadonlyArray<Instrument>> {
    if (
      !query.text.trim() || !Number.isInteger(query.limit) || query
          .limit < 1 || query
          .limit > 50 || query
          .kind === "spot"
    ) throw fail("UNSUPPORTED", "Unsupported instrument search")
    if (/^[1-9]\d*$/.test(query.text.trim())) {
      const exact = (await this
        .resolve({ venue: "ibkr", id: query.text.trim() }))
        .instrument
      return query.kind && exact.kind !== query.kind ? [] : [exact]
    }
    const id = this.id()
    const descriptions = await this.request<ContractDescription[]>(
      id,
      (on, resolve) => {
        on("symbolSamples", (req: number, samples: ContractDescription[]) => {
          if (req === id) resolve(samples)
        })
        this.transport.reqMatchingSymbols(
          id,
          query.option?.underlying ?? query.text,
        )
      },
    )
    const contracts = descriptions.flatMap(description =>
      description.contract?.secType === SecType.STK
        ? [description.contract]
        : []
    )
    if (query.kind !== "option") {
      const result: Instrument[] = []
      for (const contract of contracts.slice(0, query.limit)) {
        result.push((await this.qualify(contract)).instrument)
      }
      return result
    }
    const underlyingMatches = contracts.filter(contract =>
      contract.symbol?.toUpperCase()
        === (query.option?.underlying ?? query.text).toUpperCase()
    )
    if (underlyingMatches.length !== 1) {
      throw fail("NO_DATA", "Specify one unambiguous stock underlying")
    }
    const underlying = await this.qualify(underlyingMatches[0]!)
    const chainId = this.id()
    type Chain = {
      exchange: string
      tradingClass: string
      multiplier: string
      expirations: string[]
      strikes: number[]
    }
    const chains: Chain[] = []
    await this.request<void>(chainId, (on, resolve) => {
      on(
        "securityDefinitionOptionParameter",
        (
          req: number,
          exchange: string,
          conId: number,
          tradingClass: string,
          multiplier: string,
          expirations: string[],
          strikes: number[],
        ) => {
          if (
            req === chainId
            && conId === underlying.contract.conId
            && exchange === "SMART"
          ) {
            chains.push({
              exchange,
              tradingClass,
              multiplier,
              expirations,
              strikes,
            })
          }
        },
      )
      on("securityDefinitionOptionParameterEnd", (req: number) => {
        if (req === chainId) resolve()
      })
      this.transport.reqSecDefOptParams(
        chainId,
        underlying.contract.symbol!,
        "",
        "STK",
        underlying.contract.conId!,
      )
    })
    const option = query.option
    if (!option?.expiry || !option.strike || !option.right) {
      throw fail(
        "UNSUPPORTED",
        "Option lookup requires exact expiry, strike and call/put; no unbounded chain query",
      )
    }
    const expiry = option.expiry.replaceAll("-", "")
    const selected = chains.filter(c =>
      c.expirations.includes(expiry)
      && c.strikes.some(s => dec(s).eq(option.strike!))
    )
    if (selected.length !== 1) {
      throw fail(
        "NO_DATA",
        "Option trading class/multiplier unavailable or ambiguous",
      )
    }
    const chain = selected[0]!
    return [
      (await this.qualify({
        symbol: underlying.contract.symbol!,
        secType: SecType.OPT,
        exchange: chain.exchange,
        currency: underlying.contract.currency!,
        lastTradeDateOrContractMonth: expiry,
        strike: number(option.strike),
        right: option.right === "call" ? OptionType.Call : OptionType.Put,
        multiplier: number(chain.multiplier),
        tradingClass: chain.tradingClass,
      }))
        .instrument,
    ]
  }
  // Quote sampling is an EventEmitter subscription adapter, including its owned native sample timer.
  // @effect-diagnostics-next-line asyncFunction:off
  async quoteSnapshot(
    ref: InstrumentRef,
    metrics = false,
  ): Promise<
    {
      quote: Quote
      greeks: Position["greeks"]
      volume: string | null
      openInterest: string | null
      change: string | null
    }
  > {
    const q = await this.resolve(ref), id = this.id()
    let bid: string | null = null,
      ask: string | null = null,
      last: string | null = null,
      close: string | null = null,
      volume: string | null = null,
      openInterest: string | null = null,
      sourceAt: number | null = null
    let bidSize: number | null = null,
      askSize: number | null = null,
      lastSize: number | null = null
    let mode: Quote["mode"] = "unavailable", greeks: Position["greeks"] = null
    let sampleTimer: NodeJS.Timeout | undefined
    await this.request<void>(id, (on, resolve) => {
      on("marketDataType", (req: number, value: number) => {
        if (req === id) {
          mode = value === 1
            ? "live"
            : value === 3
            ? "delayed"
            : value === 2 || value === 4
            ? "frozen"
            : "unavailable"
        }
      })
      on("tickPrice", (req: number, field: number, price: number) => {
        if (req !== id || price < 0) return
        const value = nullable(price)
        if ([1, 66].includes(field)) bid = value
        if ([2, 67].includes(field)) ask = value
        if ([4, 68].includes(field)) last = value
        if ([9, 75].includes(field)) close = value
      })
      on("tickString", (req: number, field: number, value: string) => {
        if (req === id && [45, 88].includes(field) && /^\d+$/.test(value)) {
          sourceAt = Number(value) * 1000
        }
      })
      on("tickSize", (req: number, field: number, value: number) => {
        if (req === id && [0, 69].includes(field)) bidSize = value
        if (req === id && [3, 70].includes(field)) askSize = value
        if (req === id && [5, 71].includes(field)) lastSize = value
        if (req !== id || value < 0) return
        if (
          [8, 74].includes(field) || (q.instrument.option?.right === "call"
            ? field === 29
            : field === 30)
        ) volume = nullable(value)
        if (
          q.instrument.option && (q.instrument.option.right === "call"
            ? field === 27
            : field === 28)
        ) openInterest = nullable(value)
      })
      on(
        "tickOptionComputation",
        (
          req: number,
          field: number,
          _attribute: number | undefined,
          _vol?: number,
          delta?: number,
          _price?: number,
          _pv?: number,
          gamma?: number,
          vega?: number,
          theta?: number,
        ) => {
          if (req === id && [13, 83].includes(field)) {
            greeks = {
              delta: delta !== undefined && Math.abs(delta) <= 1
                ? nullable(delta)
                : null,
              gamma: gamma !== undefined && gamma >= 0 ? nullable(gamma) : null,
              vega: vega !== undefined && vega >= 0 ? nullable(vega) : null,
              theta: nullable(theta),
            }
          }
        },
      )
      on("tickSnapshotEnd", (req: number) => {
        if (req === id && !metrics) resolve()
      })
      // Leave deadline headroom even for short configured requests; absent metrics remain absent.
      if (metrics) {
        sampleTimer = setTimeout(
          () => resolve(),
          Math.min(1200, Math.floor((this.config.timeoutMs ?? 12_000) * 0.8)),
        )
      }
      this.transport.reqMktData(
        id,
        q.contract,
        metrics ? "100,101" : "",
        !metrics,
        false,
      )
    }, () => {
      clearTimeout(sampleTimer)
      this.transport.cancelMktData(id)
    })
    if (bid === "0" && (bidSize === null || bidSize <= 0)) bid = null
    if (ask === "0" && (askSize === null || askSize <= 0)) ask = null
    if (last === "0" && (lastSize === null || lastSize <= 0)) last = null
    if (bid === null && ask === null && last === null) {
      throw fail("NO_DATA", "No entitled quote fields returned")
    }
    if (
      sourceAt !== null
      && (sourceAt > this.now() || !Number.isSafeInteger(sourceAt))
    ) sourceAt = null
    return {
      quote: {
        instrument: { venue: ref.venue, id: ref.id },
        bid,
        ask,
        last,
        currency: q.instrument.priceCurrency,
        mode,
        sourceAt,
        receivedAt: this.now(),
        marketOpen: marketOpen(q.details, this.now()),
      },
      greeks,
      volume,
      openInterest,
      change: last !== null && close !== null && dec(close).gt(0)
        ? dec(last).minus(close).div(close).mul(100).toFixed()
        : null,
    }
  }
  // Account/PnL callbacks and their cancel operations are one external snapshot boundary.
  // @effect-diagnostics-next-line asyncFunction:off
  async accountSnapshot(): Promise<Account> {
    const id = this.id(),
      fields = new Map<
        string,
        { amount: string; currency: string; at: number }
      >()
    await this.request<void>(id, (on, resolve) => {
      on(
        "accountSummary",
        (
          req: number,
          account: string,
          tag: string,
          value: string,
          currency: string,
        ) => {
          if (
            req === id
            && account === this.config.accountId
            && ["NetLiquidation", "AvailableFunds"].includes(tag)
            && currency
            && currency !== "BASE"
          ) {
            fields.set(`${tag}:${currency}`, {
              amount: decimal(value),
              currency,
              at: this.now(),
            })
          }
        },
      )
      on("accountSummaryEnd", (req: number) => {
        if (req === id) resolve()
      })
      this.transport.reqAccountSummary(
        id,
        "All",
        "NetLiquidation,AvailableFunds",
      )
    }, () => this.transport.cancelAccountSummary(id))
    const equity =
      [...fields].find(([key]) => key.startsWith("NetLiquidation:"))?.[1]
        ?? null
    if (!equity) {
      throw fail("PERMISSION", "Configured account summary unavailable")
    }
    const pnlId = this.id()
    let dayPnl: Account["dayPnl"] = null
    try {
      dayPnl = await this.request<Account["dayPnl"]>(pnlId, (on, resolve) => {
        on("pnl", (req: number, daily: number) => {
          if (req === pnlId) {
            const value = nullable(daily)
            resolve(
              value === null
                ? null
                : { amount: value, currency: equity.currency },
            )
          }
        })
        this.transport.reqPnL(pnlId, this.config.accountId, "")
      }, () => this.transport.cancelPnL(pnlId))
    } catch (error) {
      if (
        !Schema.is(AdapterError)(error)
        || !["PERMISSION", "NO_DATA"].includes(error.code)
      ) throw error
    }
    return {
      venue: "ibkr",
      accountId: this.config.accountId,
      environment: "paper",
      equity: { amount: equity.amount, currency: equity.currency },
      available: [...fields]
        .filter(([key]) => key.startsWith("AvailableFunds:"))
        .map(([, v]) => ({ amount: v.amount, currency: v.currency })),
      dayPnl,
      receivedAt: Math.min(...[...fields.values()].map(v => v.at)),
    }
  }
  // Position/portfolio callbacks are decoded before crossing the adapter boundary.
  // @effect-diagnostics-next-line asyncFunction:off
  async positionSnapshot(): Promise<ReadonlyArray<Position>> {
    const rows = new Map<
      number,
      {
        contract: Contract
        quantity: string
        average: string | null
        at: number
      }
    >()
    await this.request<void>(null, (on, resolve) => {
      on(
        "position",
        (
          account: string,
          contract: Contract,
          quantity: number,
          average?: number,
        ) => {
          if (account === this.config.accountId && contract.conId) {
            rows.set(contract.conId, {
              contract,
              quantity: decimal(quantity),
              average: nullable(average),
              at: this.now(),
            })
          }
        },
      )
      on("positionEnd", () => resolve())
      this.transport.reqPositions()
    }, () => this.transport.cancelPositions())
    const valuations = new Map<
      number,
      {
        unrealized: string | null
        average: string | null
        currency: string | undefined
      }
    >()
    await this.request<void>(null, (on, resolve) => {
      on(
        "updatePortfolio",
        (
          contract: Contract,
          _position: number,
          _price: number,
          _value: number,
          average?: number,
          unrealized?: number,
          _realized?: number,
          account?: string,
        ) => {
          if (account === this.config.accountId && contract.conId) {
            valuations.set(contract.conId, {
              unrealized: nullable(unrealized),
              average: nullable(average),
              currency: contract.currency,
            })
          }
        },
      )
      on("accountDownloadEnd", (account: string) => {
        if (account === this.config.accountId) resolve()
      })
      this.transport.reqAccountUpdates(true, this.config.accountId)
    }, () => this.transport.reqAccountUpdates(false, this.config.accountId))
    const result: Position[] = []
    for (const row of rows.values()) {
      if (dec(row.quantity).isZero()) continue
      const q = await this.qualify(row.contract)
      const valuation = valuations.get(row.contract.conId!)
      const average = valuation?.average ?? row.average
      let greeks: Position["greeks"] = null
      if (q.instrument.kind === "option") {
        // Option greeks need the metric tick subscription; missing entitlement stays unavailable.
        try {
          greeks = (await this.quoteSnapshot(q.instrument, true)).greeks
        } catch (error) {
          if (
            !Schema.is(AdapterError)(error)
            || !["NO_DATA", "PERMISSION"].includes(error.code)
          ) throw error
        }
      }
      result.push({
        instrument: q.instrument,
        quantity: row.quantity,
        averageCost: average === null
          ? null
          : {
            amount: dec(average).div(q.instrument.contractValue).toFixed(),
            currency: q.instrument.priceCurrency,
          },
        unrealizedPnl: valuation
                ?.unrealized !== null && valuation
              ?.unrealized !== undefined && valuation
            .currency
          ? { amount: valuation.unrealized, currency: valuation.currency }
          : null,
        greeks,
        receivedAt: row.at,
      })
    }
    return result
  }
  // Join broker order/execution end markers and journal commits before releasing the snapshot.
  // @effect-diagnostics-next-line asyncFunction:off
  async orderSnapshot(): Promise<ReadonlyArray<OrderState>> {
    await this.request<void>(null, (on, resolve) => {
      on("openOrderEnd", () => resolve())
      this.transport.reqOpenOrders()
    })
    this.externalSellReservations.clear()
    await this.request<void>(null, (on, resolve) => {
      on("openOrderEnd", () => resolve())
      this.transport.reqAllOpenOrders()
    })
    await this.request<void>(null, (on, resolve) => {
      on("completedOrdersEnd", () => resolve())
      this.transport.reqCompletedOrders(true)
    })
    for (const item of this.tracked.values()) {
      await this.resolve(item.state.instrument)
    }
    const id = this.id()
    await this.request<void>(id, (on, resolve) => {
      on("execDetailsEnd", (req: number) => {
        if (req === id) resolve()
      })
      this.transport.reqExecutions(id, {
        acctCode: this.config.accountId,
        clientId: String(this.config.clientId),
      })
    })
    await this.flush()
    return [...this.tracked.values()].map(item => ({ ...item.state }))
  }
}

const sessions = new WeakMap<
  IbkrDependencies,
  { key: string; session: Session }
>()
export function sessionFor(
  config: IbkrConfig,
  deps: IbkrDependencies,
): Session {
  const key = JSON.stringify(config), existing = sessions.get(deps)
  if (existing) {
    if (existing.key !== key) {
      throw fail(
        "PERMISSION",
        "One dependency scope cannot bind multiple Gateway configurations",
      )
    }
    return existing.session
  }
  const session = new Session(config, deps)
  sessions.set(deps, { key, session })
  return session
}
