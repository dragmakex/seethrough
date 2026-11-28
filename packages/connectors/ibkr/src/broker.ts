// The vendor promise seam lives here; public methods expose only Effects.
/** @effect-diagnostics asyncFunction:skip-file */
import {
  type BrokerAdapter,
  type OrderRef,
  type OrderState,
  PreparedOrder,
  type Preview,
} from "@heads-up/contracts"
import {
  type Execution,
  type Order as VendorOrder,
  OrderAction,
  OrderType,
  TimeInForce,
} from "@stoqey/ib"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createHash } from "node:crypto"
import {
  dec,
  decimal,
  fail,
  normalizeError,
  number,
  positive,
  step,
} from "./decimal"
import { type Session, sessionFor } from "./session"
import type { IbkrConfig, IbkrDependencies } from "./types"

/** Own the vendor promise through cancellation, including listener/subscription teardown. */
export function boundary<A>(operation: (signal: AbortSignal) => Promise<A>) {
  return Effect.suspend(() => {
    let owned: Promise<A> | undefined
    return Effect
      .tryPromise({
        try: signal => {
          owned = operation(signal)
          return owned
        },
        catch: error => normalizeError(error),
      })
      .pipe(
        Effect.onInterrupt(() =>
          Effect.promise(() =>
            owned?.then(() => undefined, () => undefined) ?? Promise.resolve()
          )
        ),
      )
  })
}
function payloadHash(order: PreparedOrder) {
  return createHash("sha256")
    .update(JSON.stringify([
      order.accountId,
      order
        .instrument
        .id,
      order.side,
      order.quantity,
      order.orderType,
      order.limitPrice,
      order.timeInForce,
      order.closeOnly,
    ]))
    .digest("hex")
}
function owned(session: Session, ref: OrderRef) {
  if (
    ref.venue !== "ibkr" || ref.accountId !== session.config.accountId || ref
        .instrument
        .venue !== "ibkr" || !ref.venueOrderId || !/^\d+$/
      .test(ref.venueOrderId)
  ) {
    throw fail(
      "PERMISSION",
      "Order is not bound to the configured account/client",
      "not_sent",
    )
  }
  const item = session.tracked.get(Number(ref.venueOrderId))
  if (
    !item || item.state.clientOrderId !== ref.clientOrderId || item
        .state
        .instrument
        .id !== ref.instrument.id
  ) {
    throw fail(
      "PERMISSION",
      "Unknown owned order; reconcile before mutation",
      "not_sent",
    )
  }
  return item
}
// Qualification, market-rule reads and holdings checks share the serialized vendor transport transaction.
async function validate(session: Session, input: PreparedOrder) {
  const order = Schema.decodeUnknownSync(PreparedOrder)(input, {
    onExcessProperty: "error",
  })
  if (
    order.accountId !== session.config.accountId
    || order.instrument.venue !== "ibkr"
  ) throw fail("PERMISSION", "Prepared account binding mismatch", "not_sent")
  const q = await session.resolve(order.instrument)
  const a = q.instrument, b = order.instrument
  for (
    const key of [
      "symbol",
      "kind",
      "quantityUnit",
      "priceCurrency",
      "settlementCurrency",
      "tickSize",
      "lotSize",
      "minQuantity",
      "contractValue",
      "contractValueCurrency",
    ] as const
  ) {
    if (a[key] !== b[key]) {
      throw fail(
        "STALE",
        "Qualified contract terms changed; review again",
        "not_sent",
      )
    }
  }
  if (
    JSON.stringify(a.option) !== JSON.stringify(b.option)
    || !a.orderTypes.includes(order.orderType)
  ) {
    throw fail(
      "UNSUPPORTED",
      "Unsupported or changed contract terms",
      "not_sent",
    )
  }
  positive(order.quantity)
  step(order.quantity, a.lotSize)
  if (
    dec(order.quantity).lt(a.minQuantity)
    || (a.kind === "option" && !dec(order.quantity).isInteger())
  ) throw fail("REJECTED", "Unsupported contract quantity", "not_sent")
  if (order.orderType === "limit") {
    if (order.limitPrice === null) {
      throw fail("REJECTED", "Limit order needs an explicit price", "not_sent")
    }
    positive(order.limitPrice)
    step(order.limitPrice, a.tickSize)
    const exchanges = q.details.validExchanges?.split(",") ?? [],
      rules = q.details.marketRuleIds?.split(",") ?? []
    const rule = Number(rules[exchanges.indexOf(q.contract.exchange!)])
    if (Number.isSafeInteger(rule) && rule > 0) {
      const increments = await session.request<
        Array<{ lowEdge: number; increment: number }>
      >(null, (on, resolve) => {
        on(
          "marketRule",
          (
            id: number,
            values: Array<{ lowEdge: number; increment: number }>,
          ) => {
            if (id === rule) resolve(values)
          },
        )
        session.transport.reqMarketRule(rule)
      })
      const tier = increments
        .filter(i => dec(order.limitPrice!).gte(i.lowEdge))
        .sort((a, b) => b.lowEdge - a.lowEdge)[0]
      if (
        !tier || tier.increment <= 0
      ) {
        throw fail(
          "NO_DATA",
          "Price-dependent market rule unavailable",
          "not_sent",
        )
      }
      step(order.limitPrice, dec(tier.increment).toFixed())
    } else if (q.details.marketRuleIds) {
      throw fail("NO_DATA", "Routing market rule unavailable", "not_sent")
    }
  } else if (order.limitPrice !== null) {
    throw fail("REJECTED", "Market order cannot contain a limit", "not_sent")
  }
  if (order.side === "sell" || order.closeOnly) {
    await session.orderSnapshot()
    const positions = await session.positionSnapshot()
    const held = positions.find(p => p.instrument.id === a.id)
    const external = [...session.externalSellReservations.values()]
      .filter(r => r.instrumentId === a.id)
      .reduce((sum, r) => sum.plus(r.quantity), dec(0))
    // Working buys add holdings when filled; only sell orders (or unknown actions) reserve held units.
    const reserved = [...session.tracked.values()]
      .filter(t =>
        t.state.instrument.id === a.id
        && t.action !== "BUY"
        && !["filled", "canceled", "rejected"].includes(t.state.status)
      )
      .reduce((sum, t) => sum.plus(t.state.remainingQuantity), external)
    if (
      order.side !== "sell" || !held || dec(
        held.quantity,
      )
        .minus(reserved)
        .lt(order.quantity)
    ) {
      throw fail(
        "REJECTED",
        "Long-only sell exceeds unreserved owned units",
        "not_sent",
      )
    }
  }
  return { order, qualified: q }
}
// A preview owns its callback snapshots until their subscriptions are canceled.
async function preview(
  session: Session,
  input: PreparedOrder,
): Promise<Preview> {
  const { order } = await validate(session, input)
  const { quote } = await session.quoteSnapshot(order.instrument)
  const warnings: string[] = []
  if (quote.mode === "unavailable") {
    throw fail(
      "NO_DATA",
      "Broker market-data mode is unverified; no new order may use it",
      "not_sent",
    )
  }
  if (quote.mode !== "live") {
    if (order.orderType !== "limit") {
      throw fail(
        "STALE",
        "Delayed/frozen/unavailable data only permits explicit paper limits",
        "not_sent",
      )
    }
    warnings.push(
      `Paper limit uses ${quote.mode} market data; not a current executable price`,
    )
  }
  if (
    quote.mode === "live"
    && (quote.sourceAt === null || session.now() - quote.sourceAt > 15_000)
  ) {
    throw fail(
      "STALE",
      "Current timestamped live data required for new orders",
      "not_sent",
    )
  }
  if (order.orderType === "market" && quote.marketOpen !== true) {
    throw fail(
      "MARKET_CLOSED",
      "Current qualified regular session must be open for a market order",
      "not_sent",
    )
  }
  const price = order.limitPrice
    ?? (order.side === "buy" ? quote.ask : quote.bid)
  warnings.push(
    "Other broker sessions can change holdings and orders after review; use this PAPER account exclusively",
  )
  if (price === null || dec(price).lte(0)) {
    throw fail("NO_DATA", "Valuation unavailable", "not_sent")
  }
  if (order.orderType === "market") {
    warnings.push("Market outlay is an estimate, not a guaranteed fill")
  }
  const held = (await session.positionSnapshot()).find(p =>
    p.instrument.id === order.instrument.id
  )
  return {
    order,
    quote,
    maximumOutlay: order.side === "buy"
      ? {
        amount: decimal(
          dec(price)
            .mul(order.quantity)
            .mul(
              order
                .instrument
                .contractValue,
            )
            .toFixed(),
        ),
        currency: order.instrument.priceCurrency,
      }
      : null,
    projectedQuantity: decimal(
      (order.side === "buy"
        ? dec(held?.quantity ?? "0").plus(order.quantity)
        : dec(held?.quantity ?? "0").minus(order.quantity))
        .toFixed(),
    ),
    warnings,
  }
}
export function createAdapter(
  config: IbkrConfig,
  deps: IbkrDependencies,
): BrokerAdapter {
  const session = sessionFor(config, deps)
  // Vendor session transactions are promise adapters; public methods expose only Effects.
  const read = <A>(task: () => Promise<A>) =>
    boundary(signal =>
      session.scoped(signal, async () => {
        await session.connect()
        return task()
      })
    )
  return {
    capabilities: {
      venue: "ibkr",
      label: "IBKR PAPER",
      environment: "paper",
      kinds: ["stock", "option"],
      canRead: config.paperVerified,
      canPlace: config.paperVerified && config.readWriteVerified,
      canCancel: config.paperVerified && config.readWriteVerified,
    },
    connect: () => read(() => Promise.resolve()),
    search: query => read(() => session.search(query)),
    quote: ref =>
      read(() => session.quoteSnapshot(ref).then(snapshot => snapshot.quote)),
    account: () => read(() => session.accountSnapshot()),
    positions: () => read(() => session.positionSnapshot()),
    orders: () => read(() => session.orderSnapshot()),
    preview: order => read(() => preview(session, order)),
    // Dispatch is sequenced with durable journal commits at the external broker/storage boundary.

    submit: (input, clientOrderId) =>
      read(async () => {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientOrderId)) {
          throw fail("REJECTED", "Invalid stable orderRef", "not_sent")
        }
        const previous = [...session
          .tracked
          .values()]
          .find(item => item.state.clientOrderId === clientOrderId)
        if (previous) {
          const bound = await deps
            .reserveOrderId({
              accountId: config.accountId,
              clientId: config.clientId,
              clientOrderId,
              minimum: session.nextOrderId,
              payloadHash: payloadHash(input),
            })
          if (
            bound.fresh || String(bound.orderId) !== previous.state.venueOrderId
          ) {
            throw fail(
              "TRANSPORT",
              "Durable dispatch identity is inconsistent; never resend",
              "unknown",
            )
          }
          await session.orderSnapshot()
          return previous.state
        }
        const { order } = await preview(session, input)
        const qualified = await session.resolve(order.instrument)
        const hash = payloadHash(order)
        const reservation = await deps.reserveOrderId({
          accountId: config.accountId,
          clientId: config.clientId,
          clientOrderId,
          minimum: session.nextOrderId,
          payloadHash: hash,
        })
        if (
          !Number.isSafeInteger(reservation.orderId) || reservation.orderId < 0
        ) throw fail("REJECTED", "Invalid durable ID", "not_sent")
        if (!reservation.fresh) {
          await session.orderSnapshot()
          const previous = session.tracked.get(reservation.orderId)
          if (previous) return previous.state
          throw fail(
            "TRANSPORT",
            "Previously reserved dispatch has unknown outcome; never resend",
            "unknown",
          )
        }
        if (reservation.orderId < session.nextOrderId) {
          throw fail(
            "REJECTED",
            "Durable allocator returned an obsolete broker ID",
            "not_sent",
          )
        }
        session.nextOrderId = reservation.orderId + 1
        const state: OrderState = {
          venue: "ibkr",
          accountId: config.accountId,
          instrument: { venue: "ibkr", id: order.instrument.id },
          clientOrderId,
          venueOrderId: String(reservation.orderId),
          status: "submitting",
          requestedQuantity: order.quantity,
          filledQuantity: "0",
          remainingQuantity: order.quantity,
          averageFillPrice: null,
          updatedAt: session.now(),
          reason: null,
        }
        const item = {
          state,
          permId: null,
          executions: new Map<string, Execution>(),
          action: order.side === "buy" ? ("BUY" as const) : ("SELL" as const),
        }
        session.tracked.set(reservation.orderId, item)
        session.persist(item)
        await session.flush()
        const vendor: VendorOrder = {
          account: config.accountId,
          clientId: config.clientId,
          orderRef: clientOrderId,
          action: order.side === "buy" ? OrderAction.BUY : OrderAction.SELL,
          orderType: order.orderType === "limit"
            ? OrderType.LMT
            : OrderType.MKT,
          totalQuantity: number(order.quantity),
          tif: order.timeInForce === "DAY" ? TimeInForce.DAY : TimeInForce.GTC,
          transmit: true,
          ...(order.limitPrice === null
            ? {}
            : { lmtPrice: number(order.limitPrice) }),
        }
        if (!session.ready) {
          throw fail(
            "TRANSPORT",
            "Connection changed before dispatch; reservation cannot be resent",
            "not_sent",
          )
        }
        try {
          await session.request<void>(reservation.orderId, (on, resolve) => {
            on("openOrder", (id: number) => {
              if (id === reservation.orderId) resolve()
            })
            on("orderStatus", (id: number) => {
              if (id === reservation.orderId) resolve()
            })
            session.transport.placeOrder(
              reservation.orderId,
              qualified.contract,
              vendor,
            )
          })
        } catch {
          if (!["filled", "canceled", "rejected"].includes(item.state.status)) {
            item.state = {
              ...item.state,
              status: "unknown",
              reason: "Dispatch outcome unknown; reconcile, never resend",
              updatedAt: session.now(),
            }
          }
          session.persist(item)
          await session.flush()
          return item.state
        }
        await session.flush()
        return item.state
      }),
    // Cancellation acknowledgment and durable outcome tracking are one owned vendor transaction.

    cancel: (ref, cancelRequestId) =>
      read(async () => {
        const item = owned(session, ref)
        if (
          ["filled", "canceled", "rejected"].includes(item.state.status)
        ) return item.state
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(cancelRequestId)) {
          throw fail("REJECTED", "Invalid stable cancellation ID", "not_sent")
        }
        const reserved = await deps
          .reserveOrderId({
            accountId: config
              .accountId,
            clientId: config.clientId,
            clientOrderId: `cancel:${cancelRequestId}`,
            minimum: session.nextOrderId,
            payloadHash: createHash("sha256")
              .update(JSON.stringify(ref))
              .digest("hex"),
          })
        session.nextOrderId = Math.max(
          session.nextOrderId,
          reserved.orderId + 1,
        )
        if (!reserved.fresh) {
          await session.orderSnapshot()
          return item.state
        }
        item.state = {
          ...item.state,
          status: "cancel_pending",
          updatedAt: session.now(),
        }
        session.persist(item)
        await session.flush()
        try {
          await session.request<void>(
            Number(ref.venueOrderId),
            (on, resolve) => {
              on("orderStatus", (id: number) => {
                if (id === Number(ref.venueOrderId)) resolve()
              })
              session.transport.cancelOrder(Number(ref.venueOrderId))
            },
          )
        } catch {
          if (
            !["filled", "canceled", "rejected"].includes(item.state.status)
          ) {
            item.state = {
              ...item.state,
              status: "unknown",
              reason: "Cancellation outcome unknown; reconcile",
              updatedAt: session.now(),
            }
          }
          session.persist(item)
        }
        await session.flush()
        return item.state
      }),
    // Reconciliation waits for callback end markers and the durable journal before releasing ownership.

    reconcile: ref =>
      read(async () => {
        await session.orderSnapshot()
        if (
          ref.venue === "ibkr"
          && ref.accountId === config.accountId
          && ref.venueOrderId
          && !session.tracked.has(Number(ref.venueOrderId))
        ) {
          throw fail(
            "TRANSPORT",
            "Broker history is insufficient to establish the requested operation; outcome remains unknown",
            "unknown",
          )
        }
        const item = owned(session, ref)
        return item.state
      }),
    disconnect: () => boundary(() => session.disconnect()),
  }
}
