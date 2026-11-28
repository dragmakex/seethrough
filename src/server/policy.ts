import Decimal from "decimal.js"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import {
  type Account,
  type AdapterError,
  type BrokerAdapter,
  type Instrument,
  Intent,
  type Money,
  type OrderState,
  type Position,
  PreparedOrder,
  type Preview,
} from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import {
  Alert,
  type OperationReceipt,
  type ReceiptSnapshot,
  type Review,
} from "../../packages/contracts/src/platform"
import { digest, secretMatches } from "./auth"
import { encodeJson } from "./json"
import { type OperationRow, terminal, type TradingStore } from "./store"

const ExactDecimal = Decimal.clone({
  precision: 512,
  rounding: Decimal.ROUND_DOWN,
})
const dec = (value: string) => new ExactDecimal(value)
const strict = { onExcessProperty: "error" } as const
const failure = (code: string, message: string) =>
  new PlatformError({ code, message })
const adapterFailure = (error: AdapterError) =>
  failure(
    error.code === "AUTH_REQUIRED" ? "BROKER_AUTH_REQUIRED" : error.code,
    error.message,
  )
const sameInventory = (left: Instrument, right: Instrument) =>
  left.venue === right.venue
  && left.kind === right.kind
  && (left.kind === "spot"
    ? left.contractValueCurrency === right.contractValueCurrency
    : left.id === right.id)
export interface PolicyDependencies {
  store: TradingStore
  brokers: ReadonlyMap<string, BrokerAdapter>
  now: () => number
  id: () => string
  token: () => string
  usdValue: (venue: string, money: Money) => Effect.Effect<Money, PlatformError>
}
export interface TradingPolicy {
  propose(
    sessionId: string,
    input: Intent,
  ): Effect.Effect<Review, PlatformError>
  confirm(
    sessionId: string,
    proposalId: string,
    input: { token: string; ticketHash: string },
    key: string,
  ): Effect.Effect<OperationReceipt, PlatformError>
  reject(
    sessionId: string,
    proposalId: string,
  ): Effect.Effect<void, PlatformError>
  reconcile(venue?: string): Effect.Effect<void, PlatformError>
  evaluateAlerts(): Effect.Effect<void, PlatformError>
  receipt(
    sessionId: string,
    operationId: string,
  ): Effect.Effect<OperationReceipt, PlatformError>
  currentReview(sessionId: string): Review | null
  latestReceipt(
    sessionId: string,
  ): Effect.Effect<OperationReceipt | null, PlatformError>
  setAlert(
    sessionId: string,
    input: {
      instrument: { venue: string; id: string }
      direction: "above" | "below"
      price: string
    },
  ): Effect.Effect<Alert, PlatformError>
  getAlert(
    sessionId: string,
    alertId: string,
  ): Effect.Effect<Alert, PlatformError>
  refreshAlerts(
    sessionId: string,
  ): Effect.Effect<readonly Alert[], PlatformError>
  deleteAlert(sessionId: string, id: string): Effect.Effect<void, PlatformError>
}
export function createPolicy(
  { store, brokers, now, id, token, usdValue }: PolicyDependencies,
): TradingPolicy {
  const locks = new Map<string, Semaphore.Semaphore>()
  const reviews = new Map<string, Review>()
  const lock = (venue: string) => {
    let value = locks.get(venue)
    if (!value) {
      value = Semaphore.makeUnsafe(1)
      locks.set(venue, value)
    }
    return value
  }
  const brokerFor = (venue: string) =>
    Effect.suspend(() => {
      const broker = brokers.get(venue)
      return broker
        ? Effect.succeed(broker)
        : Effect.fail(failure("UNSUPPORTED", "Venue is not registered"))
    })
  const reservations = (venue: string, accountId: string) =>
    store
      .db
      .query<OperationRow, [string, string]>(
        "SELECT * FROM operations WHERE venue=? AND account_id=? AND terminal=0",
      )
      .all(venue, accountId)
  const qualify = (broker: BrokerAdapter, input: Intent) =>
    Effect.gen(function*() {
      const results = yield* broker
        .search({ text: input.instrument.id, limit: 50 })
        .pipe(Effect.mapError(adapterFailure))
      const exact = results.filter(item =>
        item.id === input.instrument.id && item.venue === input.instrument.venue
      )
      if (exact.length !== 1) {
        return yield* failure("NO_DATA", "Exact instrument cannot be qualified")
      }
      return exact[0]!
    })
  const validate = (
    broker: BrokerAdapter,
    order: PreparedOrder,
    account: Account,
    positions: readonly Position[],
  ) =>
    Effect.gen(function*() {
      if (
        !broker.capabilities.canPlace
        || order.accountId !== account.accountId
        || order
            .instrument
            .venue !== account.venue
      ) {
        return yield* failure(
          "PERMISSION",
          "Order account or venue is not authorized",
        )
      }
      const instrument = order.instrument
      if (
        !instrument.orderTypes.includes(order.orderType)
        || (instrument.kind === "option" && (order
              .orderType !== "limit" || (order
                .side === "buy" && dec(order.quantity).gt(1))))
      ) {
        return yield* failure(
          "UNSUPPORTED",
          "Unsupported order type or option contract limit",
        )
      }
      if (
        dec(order.quantity).lt(instrument.minQuantity)
        || !dec(order.quantity).mod(instrument.lotSize).eq(0)
      ) {
        return yield* failure(
          "REJECTED",
          "Quantity violates instrument lot or minimum",
        )
      }
      if (
        (order.orderType === "limit") !== (order.limitPrice !== null)
        || (order.limitPrice !== null && (!dec(
          order.limitPrice,
        )
          .gt(0) || !dec(order.limitPrice).mod(instrument.tickSize).eq(0)))
      ) {
        return yield* failure(
          "REJECTED",
          "Limit price violates instrument tick rules",
        )
      }
      const pending = yield* store.attempt(() =>
        reservations(account.venue, account.accountId)
      )
      if (
        pending.some(row =>
          ["unknown", "submitting"].includes(
            store.decodeReceipt(row).state.status,
          )
        )
      ) {
        return yield* failure(
          "RECONCILIATION_REQUIRED",
          "Uncertain operations must reconcile before new risk",
        )
      }
      if (order.side === "sell") {
        const held = positions.find(position =>
          sameInventory(position.instrument, instrument)
        )
        const reserved = pending
          .filter(row =>
            row.side === "sell"
            && store.decodeReceipt(row).review.order !== null
            && sameInventory(
              store
                .decodeReceipt(row)
                .review
                .order!
                .instrument,
              instrument,
            )
          )
          .reduce(
            (sum, row) =>
              sum.plus(store.decodeReceipt(row).state.remainingQuantity),
            dec("0"),
          )
        if (!held || dec(held.quantity).minus(reserved).lt(order.quantity)) {
          return yield* failure(
            "REJECTED",
            "Insufficient unreserved owned units; short opening is disabled",
          )
        }
      }
      const preview = yield* broker.preview(order).pipe(
        Effect.mapError(adapterFailure),
      )
      const quote = preview.quote
      if (
        quote.instrument.id !== instrument.id
        || quote.instrument.venue !== instrument.venue
        || quote.currency !== instrument.priceCurrency
      ) {
        return yield* failure(
          "REJECTED",
          "Quote instrument or currency mismatch",
        )
      }
      if (
        quote.mode === "unavailable"
        || (quote.sourceAt !== null && quote.sourceAt > now() + 1000)
      ) return yield* failure("NO_DATA", "Valuation unavailable")
      if (
        quote.mode === "live"
        && (quote.sourceAt === null || now() - quote.sourceAt > 15_000)
      ) {
        return yield* failure(
          "STALE",
          "Live quote is unavailable or older than fifteen seconds",
        )
      }
      if (
        quote.mode !== "live" && order.orderType !== "limit"
      ) {
        return yield* failure(
          "STALE",
          "Delayed or frozen data permits only an explicitly priced limit order",
        )
      }
      if (
        quote.marketOpen === false && order.orderType !== "limit"
      ) {
        return yield* failure(
          "MARKET_CLOSED",
          "Closed market requires an explicit limit",
        )
      }
      const warnings = [...preview.warnings]
      if (quote.mode !== "live") {
        warnings.push(
          "Delayed/frozen quote; user-priced paper limit only",
        )
      }
      if (quote.marketOpen === false) {
        warnings.push(
          "Market closed; broker may hold this limit order",
        )
      }
      if (order.side === "buy") {
        if (
          !preview.maximumOutlay || !dec(preview.maximumOutlay.amount).gt(0)
        ) {
          return yield* failure(
            "NO_DATA",
            "Verified premium or cash valuation is required",
          )
        }
        const cost = preview.maximumOutlay
        const usd = yield* usdValue(account.venue, cost)
        if (
          usd.currency !== "USD"
          || !dec(usd.amount).isFinite()
          || dec(usd.amount).gt(2000)
          || dec(usd.amount).lte(0)
        ) {
          return yield* failure(
            "REJECTED",
            "New cash outlay exceeds the USD 2,000 policy cap or lacks verified USD conversion",
          )
        }
        const funds = account.available.find(money =>
          money.currency === cost.currency
        )
        const reservedCash = pending
          .filter(row =>
            row.side === "buy" && row.reservation_currency === cost.currency
          )
          .reduce((sum, row) => {
            const state = store.decodeReceipt(row).state
            return sum.plus(
              dec(row.reservation_cash).mul(state.remainingQuantity).div(
                state.requestedQuantity,
              ),
            )
          }, dec("0"))
        if (
          !funds || dec(funds.amount).minus(reservedCash).lt(cost.amount)
        ) {
          return yield* failure(
            "REJECTED",
            "Insufficient unreserved cash in the premium currency",
          )
        }
      }
      return { ...preview, warnings }
    })
  const prepare = (sessionId: string, input: Intent) =>
    Effect.gen(function*() {
      const broker = yield* brokerFor(input.instrument.venue)
      const account = yield* broker.account().pipe(
        Effect.mapError(adapterFailure),
      )
      let order: PreparedOrder | null = null,
        cancel: OrderState | null = null,
        preview: Preview | null = null
      if (input.kind === "cancel") {
        if (!broker.capabilities.canCancel) {
          return yield* failure("PERMISSION", "Cancellation unavailable")
        }
        const orders = yield* broker
          .orders()
          .pipe(Effect.mapError(adapterFailure))
        cancel = orders
          .find(item =>
            item.accountId === account.accountId
            && item
                .instrument
                .id === input.instrument.id
            && item.instrument.venue === input.instrument.venue
            && item.venueOrderId === input.venueOrderId
          ) ?? null
        if (
          !cancel
          || terminal[cancel.status]
          || cancel.status === "unknown"
          || cancel.status === "submitting"
        ) {
          return yield* failure(
            "REJECTED",
            "A known working order in this account is required",
          )
        }
      } else {
        const instrument: Instrument = yield* qualify(broker, input)
        const positions = yield* broker.positions().pipe(
          Effect.mapError(adapterFailure),
        )
        let quantity: Decimal
        if (input.quantity.kind === "units") {
          quantity = dec(
            input.quantity.value,
          )
        } else if (input.quantity.kind === "position_fraction") {
          const held = positions.find(item =>
            sameInventory(item.instrument, instrument)
          )
          if (!held || input.side !== "sell") {
            return yield* failure(
              "REJECTED",
              "A position fraction requires owned units and a sell",
            )
          }
          quantity = dec(held.quantity)
            .mul(input.quantity.value)
            .div(instrument.lotSize)
            .floor()
            .mul(instrument.lotSize)
        } else {
          if (
            input.side !== "buy"
            || input.orderType !== "limit"
            || !input.limitPrice
            || input
                .quantity
                .value
                .currency !== instrument.priceCurrency
          ) {
            return yield* failure(
              "REJECTED",
              "Budget buys need an explicit limit in the instrument premium currency",
            )
          }
          const unitOrder: PreparedOrder = {
            instrument,
            accountId: account.accountId,
            side: "buy",
            quantity: instrument.minQuantity,
            orderType: "limit",
            limitPrice: input.limitPrice,
            timeInForce: "GTC",
            closeOnly: false,
          }
          const unitPreview = yield* broker.preview(unitOrder).pipe(
            Effect.mapError(adapterFailure),
          )
          const unitCost = unitPreview.maximumOutlay
          if (
            !unitCost
            || unitCost.currency !== input.quantity.value.currency
            || !dec(unitCost.amount).gt(0)
          ) {
            return yield* failure(
              "NO_DATA",
              "Adapter premium valuation is unavailable in the requested budget currency",
            )
          }
          quantity = dec(input.quantity.value.amount)
            .div(unitCost.amount)
            .mul(unitOrder.quantity)
            .div(instrument.lotSize)
            .floor()
            .mul(instrument.lotSize)
        }
        order = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(PreparedOrder)({
              instrument,
              accountId: account.accountId,
              side: input.side,
              quantity: quantity.toFixed(),
              orderType: input.orderType,
              limitPrice: input.limitPrice,
              timeInForce: input
                      .orderType === "limit" || instrument.kind === "spot"
                ? "GTC"
                : "DAY",
              closeOnly: input.side === "sell",
            }, strict),
          catch: () =>
            failure("REJECTED", "Resolved quantity or order terms are invalid"),
        })
        preview = yield* validate(broker, order, account, positions)
        if (
          input.quantity.kind === "budget"
          && preview.maximumOutlay
          && (preview.maximumOutlay.currency !== input.quantity.value.currency
            || dec(preview.maximumOutlay.amount).gt(
              input.quantity.value.amount,
            ))
        ) {
          return yield* failure(
            "REJECTED",
            "Resolved outlay exceeds the exact user budget",
          )
        }
      }
      const createdAt = now(), approval = token()
      const terms = {
        kind: input.kind,
        accountId: account.accountId,
        order,
        cancel,
        preview,
        createdAt,
        expiresAt: createdAt + 30_000,
      }
      const review: Review = {
        id: id(),
        token: approval,
        ticketHash: digest(encodeJson(terms)),
        createdAt,
        expiresAt: terms.expiresAt,
        venue: account.venue,
        accountSuffix: account.accountId.slice(-4),
        environment: account.environment,
        kind: input.kind,
        order,
        cancel,
        preview,
        warnings: preview?.warnings ?? [],
        defaultChoice: "NO",
      }
      yield* store.attempt(() =>
        store.db.transaction(() => {
          store
            .db
            .query(
              "UPDATE proposals SET status='REJECTED' WHERE session_id=? AND status='REVIEW'",
            )
            .run(sessionId)
          store
            .db
            .query(
              "INSERT INTO proposals(id,session_id,token_hash,ticket_hash,expires_at,status,review,account_id) VALUES(?,?,?,?,?,'REVIEW',?,?)",
            )
            .run(
              review.id,
              sessionId,
              digest(approval),
              review.ticketHash,
              review.expiresAt,
              encodeJson({ ...review, token: "" }),
              account.accountId,
            )
          store
            .db
            .query(
              "INSERT INTO audit_events(kind,reference,at) VALUES('review',?,?)",
            )
            .run(review.id, now())
        })()
      )
      reviews.set(sessionId, review)
      return review
    })
  const propose = (sessionId: string, input: Intent) =>
    Effect.gen(function*() {
      const intent = yield* Effect.try({
        try: () => Schema.decodeUnknownSync(Intent)(input, strict),
        catch: () => failure("REJECTED", "Invalid intent"),
      })
      return yield* prepare(sessionId, intent).pipe(
        Semaphore.withPermit(lock(intent.instrument.venue)),
      )
    })
  // Post-authorization receipt snapshots are best-effort and independently timed out.
  const afterSnapshot = (broker: BrokerAdapter, tick: () => number) =>
    Effect
      .gen(function*() {
        const snapshotAccount = yield* broker.account()
        const snapshotPositions = yield* broker.positions()
        return {
          account: snapshotAccount,
          positions: [...snapshotPositions],
          observedAt: tick(),
        }
      })
      .pipe(
        Effect.timeout("2 seconds"),
        Effect.catch(() => Effect.succeed(null)),
      )
  const confirm = (
    sessionId: string,
    proposalId: string,
    input: { token: string; ticketHash: string },
    key: string,
  ) => {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) {
      return Effect.fail(
        failure("REJECTED", "A stable idempotency key is required"),
      )
    }
    return store.attempt(() => store.proposal(proposalId)).pipe(
      Effect.flatMap(row => {
        if (
          !row
          || row.session_id !== sessionId
          || row.ticket_hash !== input.ticketHash
          || !secretMatches(digest(input.token), row.token_hash)
        ) {
          return Effect.fail(
            failure(
              "PERMISSION",
              "Review ownership, token or immutable hash mismatch",
            ),
          )
        }
        const review = store.decodeReview(row)
        return Effect
          .gen(function*() {
            const existing = yield* store.attempt(() =>
              store
                .db
                .query<OperationRow, [string, string]>(
                  "SELECT * FROM operations WHERE session_id=? AND idempotency_key=?",
                )
                .get(sessionId, key)
            )
            if (existing) {
              if (
                existing.ticket_hash !== input.ticketHash
                || existing.proposal_id !== proposalId
              ) {
                return yield* failure(
                  "REJECTED",
                  "Idempotency key was already used for different terms",
                )
              }
              return store.decodeReceipt(existing)
            }
            const current = yield* store.attempt(() =>
              store.proposal(proposalId)
            )
            if (
              !current
              || current.status !== "REVIEW"
              || current.expires_at <= now()
            ) {
              return yield* failure(
                "EXPIRED",
                "Review is no longer confirmable",
              )
            }
            const broker = yield* brokerFor(review.venue)
            const account = yield* broker.account().pipe(
              Effect.mapError(adapterFailure),
            )
            if (
              account.accountId !== current.account_id
              || account.environment !== review.environment
            ) {
              return yield* failure(
                "PERMISSION",
                "Configured broker account changed",
              )
            }
            let checked: Preview | null = null
            let before: ReceiptSnapshot | null = null
            if (review.order) {
              const instrument = yield* qualify(broker, {
                kind: "place",
                instrument: review.order.instrument,
                side: review.order.side,
                quantity: { kind: "units", value: review.order.quantity },
                orderType: review.order.orderType,
                limitPrice: review.order.limitPrice,
              })
              if (
                encodeJson(instrument) !== encodeJson(review.order.instrument)
              ) {
                return yield* failure(
                  "REJECTED",
                  "Instrument terms changed; request a new review",
                )
              }
              const positions = yield* broker.positions().pipe(
                Effect.mapError(adapterFailure),
              )
              before = { account, positions: [...positions], observedAt: now() }
              checked = yield* validate(
                broker,
                review.order,
                account,
                positions,
              )
              if (
                checked.maximumOutlay?.currency !== review
                    .preview
                    ?.maximumOutlay
                    ?.currency
                || (checked.maximumOutlay && review
                  .preview
                  ?.maximumOutlay && dec(checked.maximumOutlay.amount).gt(
                    review
                      .preview
                      .maximumOutlay
                      .amount,
                  ))
              ) {
                return yield* failure(
                  "REJECTED",
                  "Cost increased; request a new immutable review",
                )
              }
            } else if (
              !review.cancel || !broker.capabilities.canCancel
            ) {
              return yield* failure("PERMISSION", "Cancellation is unavailable")
            }
            if (
              !review.order
            ) {
              const positions = yield* broker.positions().pipe(
                Effect.timeout("2 seconds"),
                Effect.catch(() => Effect.succeed(null)),
              )
              if (positions) {
                before = {
                  account,
                  positions: [...positions],
                  observedAt: now(),
                }
              }
            }
            const operationId = id(),
              clientOrderId = operationId
                .replaceAll(/[^A-Za-z0-9]/g, "")
                .slice(0, 32)
            const state: OrderState = review
                .cancel
              ? {
                ...review.cancel,
                status: "cancel_pending",
                updatedAt: now(),
              }
              : {
                venue: review.venue,
                accountId: account.accountId,
                instrument: {
                  venue: review.venue,
                  id: review.order!.instrument.id,
                },
                clientOrderId,
                venueOrderId: null,
                status: "submitting",
                requestedQuantity: review.order!.quantity,
                filledQuantity: "0",
                remainingQuantity: review.order!.quantity,
                averageFillPrice: null,
                updatedAt: now(),
                reason: null,
              }
            const receipt: OperationReceipt = {
              id: operationId,
              review,
              state,
              before,
              after: null,
              createdAt: now(),
              updatedAt: now(),
            }
            yield* store.attempt(() =>
              store.db.transaction(() => {
                const actual = store.proposal(proposalId)
                if (
                  !actual
                  || actual.status !== "REVIEW"
                  || actual.expires_at <= now()
                ) throw failure("EXPIRED", "Review expired while validating")
                if (
                  store
                    .db
                    .query(
                      "SELECT 1 FROM operations WHERE session_id=? AND idempotency_key=?",
                    )
                    .get(sessionId, key)
                ) {
                  throw failure(
                    "REJECTED",
                    "Idempotency key was already used for different terms",
                  )
                }
                const day = Math.floor(now() / 86_400_000) * 86_400_000
                const count = store
                  .db
                  .query<{ n: number }, [string, number]>(
                    "SELECT COUNT(*) n FROM operations WHERE venue=? AND kind='place' AND created_at>=?",
                  )
                  .get(review.venue, day)!
                  .n
                if (review.kind === "place" && count >= 20) {
                  throw failure(
                    "REJECTED",
                    "Daily venue approval limit reached",
                  )
                }
                store
                  .db
                  .query(
                    "UPDATE proposals SET status='SUBMITTING' WHERE id=? AND status='REVIEW'",
                  )
                  .run(proposalId)
                store
                  .db
                  .query(
                    "INSERT INTO operations(id,session_id,proposal_id,idempotency_key,ticket_hash,receipt,reservation_quantity,reservation_cash,reservation_currency,venue,account_id,instrument_id,side,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  )
                  .run(
                    operationId,
                    sessionId,
                    proposalId,
                    key,
                    input.ticketHash,
                    encodeJson(receipt),
                    review.order?.quantity ?? "0",
                    checked?.maximumOutlay?.amount ?? "0",
                    checked?.maximumOutlay?.currency ?? "",
                    review.venue,
                    account.accountId,
                    state.instrument.id,
                    review.order?.side ?? "",
                    review.kind,
                    now(),
                  )
                store
                  .db
                  .query(
                    "INSERT INTO audit_events(kind,reference,at) VALUES('authorized',?,?)",
                  )
                  .run(operationId, now())
              })()
            )
            reviews.delete(sessionId)
            // Approval and stable ID are durable before entering the transport. Never retry this effect.
            const observed = yield* (review.order
              ? broker.submit(review.order, clientOrderId)
              : broker.cancel(review.cancel!, clientOrderId))
              .pipe(
                Effect.catch((error: AdapterError) =>
                  Effect.succeed<OrderState>({
                    ...state,
                    status: error.outcome === "not_sent"
                      ? (review.kind === "cancel"
                        ? "working"
                        : "rejected")
                      : "unknown",
                    reason: error.message,
                    updatedAt: now(),
                  })
                ),
                Effect.uninterruptible,
              )
            const result = { ...receipt, state: observed, updatedAt: now() }
            yield* store.attempt(() => store.saveReceipt(result))
            const after = yield* afterSnapshot(broker, now)
            const contextual = { ...result, after }
            yield* store.attempt(() => store.saveReceipt(contextual))
            return contextual
          })
          .pipe(Semaphore.withPermit(lock(review.venue)))
      }),
    )
  }
  // One nonterminal operation reconciles under its venue lock; failures persist an UNKNOWN marker.
  const reconcileRow = (broker: BrokerAdapter, row: OperationRow) =>
    Effect
      .gen(function*() {
        const previous = store.decodeReceipt(row)
        const observed = yield* broker.reconcile(previous.state).pipe(
          Effect.mapError(adapterFailure),
        )
        if (
          observed.accountId !== row.account_id
          || observed
              .instrument
              .id !== row.instrument_id
          || observed.instrument.venue !== row.venue
          || observed.clientOrderId !== previous.state.clientOrderId
        ) {
          return yield* failure(
            "PERMISSION",
            "Reconciled broker identity mismatch",
          )
        }
        yield* store.attempt(() =>
          store.saveReceipt({
            ...previous,
            state: observed,
            updatedAt: now(),
          })
        )
      })
      .pipe(
        Semaphore.withPermit(lock(row.venue)),
        Effect.catch(error =>
          store.attempt(() => {
            const previous = store.decodeReceipt(
              store.operation(row.id) ?? row,
            )
            const reason =
              `Reconciliation ${error.code}: ${error.message}; operator verification required`
                .slice(0, 256)
            if (
              previous.state.status !== "unknown"
              || previous.state.reason !== reason
            ) {
              store.saveReceipt({
                ...previous,
                state: { ...previous.state, status: "unknown", reason },
                updatedAt: now(),
              })
              store
                .db
                .query(
                  "INSERT INTO audit_events(kind,reference,at) VALUES('reconcile_error',?,?)",
                )
                .run(row.id, now())
            }
          })
        ),
      )
  const reconcile = (venue?: string) =>
    Effect.gen(function*() {
      const rows = yield* store.attempt(() =>
        venue === undefined
          ? store
            .db
            .query<OperationRow, []>(
              "SELECT * FROM operations WHERE terminal=0",
            )
            .all()
          : store
            .db
            .query<OperationRow, [string]>(
              "SELECT * FROM operations WHERE terminal=0 AND venue=?",
            )
            .all(venue)
      )
      yield* Effect.forEach(rows, row => {
        const broker = brokers.get(row.venue)
        if (!broker) return Effect.void
        return reconcileRow(broker, row)
      }, { discard: true })
    })
  const receipt = (sessionId: string, operationId: string) =>
    Effect.gen(function*() {
      const row = yield* store.attempt(() => store.operation(operationId))
      if (!row || row.session_id !== sessionId) {
        return yield* failure(
          "PERMISSION",
          "Operation not owned by this session",
        )
      }
      // Only this operation's venue reconciles on read; a receipt poll must not sweep every venue.
      yield* reconcile(row.venue)
      const refreshed = yield* store.attempt(() => store.operation(operationId))
      return store.decodeReceipt(refreshed ?? row)
    })
  // One threshold quote read; failures never interrupt broker policy or other alerts.
  const evaluateAlert = (
    broker: BrokerAdapter,
    owner: string,
    alert: Alert,
  ) =>
    Effect
      .gen(function*() {
        const quote = yield* broker.quote(alert.instrument).pipe(
          Effect.mapError(adapterFailure),
        )
        if (
          quote.mode !== "live" || quote.sourceAt === null || now() - quote
                  .sourceAt > 15_000 || quote
              .last === null
        ) return
        const hit = alert.direction === "above"
          ? dec(quote.last).gte(alert.price)
          : dec(quote.last).lte(alert.price)
        yield* store.attempt(() =>
          store
            .db
            .query("UPDATE alerts SET alert=? WHERE id=? AND session_id=?")
            .run(
              encodeJson({
                ...alert,
                quote,
                triggeredAt: hit ? now() : null,
              }),
              alert.id,
              owner,
            )
        )
      })
      .pipe(Effect.catch(() => Effect.void))
  const refreshAlerts = (sessionId: string) =>
    Effect.gen(function*() {
      const alerts = yield* store.attempt(() => store.alerts(sessionId))
      yield* Effect.forEach(alerts, alert => {
        if (alert.triggeredAt !== null) return Effect.void
        const broker = brokers.get(alert.instrument.venue)
        if (!broker) return Effect.void
        return evaluateAlert(broker, sessionId, alert)
      }, { discard: true })
      return yield* store.attempt(() => store.alerts(sessionId))
    })
  // Thresholds stay evaluated by the server tick even when no lens client is connected.
  const evaluateAlerts = () =>
    Effect.gen(function*() {
      const sessions = yield* store.attempt(() =>
        store
          .db
          .query<{ session_id: string }, []>(
            "SELECT DISTINCT session_id FROM alerts",
          )
          .all()
          .map(row => row.session_id)
      )
      for (const sessionId of sessions) {
        yield* refreshAlerts(sessionId).pipe(Effect.catch(() => Effect.void))
      }
    })
  return {
    propose,
    confirm,
    reconcile,
    receipt,
    refreshAlerts,
    evaluateAlerts,
    currentReview: sessionId => {
      const review = reviews.get(sessionId)
      return review && review.expiresAt > now() ? review : null
    },
    latestReceipt: sessionId =>
      store.attempt(() => {
        const row = store
          .db
          .query<OperationRow, [string]>(
            "SELECT * FROM operations WHERE session_id=? ORDER BY created_at DESC LIMIT 1",
          )
          .get(sessionId)
        return row ? store.decodeReceipt(row) : null
      }),
    reject: (sessionId, proposalId) =>
      store.attempt(() => {
        store
          .db
          .query(
            "UPDATE proposals SET status='REJECTED' WHERE id=? AND session_id=? AND status='REVIEW'",
          )
          .run(proposalId, sessionId)
        if (reviews.get(sessionId)?.id === proposalId) reviews.delete(sessionId)
      }),
    setAlert: (sessionId, input) =>
      store.attempt(() => {
        const alert = Schema.decodeUnknownSync(Alert)({
          ...input,
          id: id(),
          triggeredAt: null,
          quote: null,
        }, strict)
        store
          .db
          .query("INSERT INTO alerts(id,session_id,alert) VALUES(?,?,?)")
          .run(alert.id, sessionId, encodeJson(alert))
        return alert
      }),
    getAlert: (sessionId, alertId) =>
      store.attempt(() => {
        const alert = store.alert(sessionId, alertId)
        if (alert === null) {
          throw failure("NOT_FOUND", "No such alert for this session")
        }
        return alert
      }),
    deleteAlert: (sessionId, alertId) =>
      store.attempt(() => {
        store.db.query("DELETE FROM alerts WHERE id=? AND session_id=?").run(
          alertId,
          sessionId,
        )
      }),
  }
}
