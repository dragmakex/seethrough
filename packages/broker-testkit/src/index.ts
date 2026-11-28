import {
  type BrokerAdapter,
  type Instrument,
  type OrderRef,
  OrderState,
  type PreparedOrder,
} from "@heads-up/contracts"
import Decimal from "decimal.js"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export class ContractViolation
  extends Schema.TaggedErrorClass<ContractViolation>()("ContractViolation", {
    message: Schema.String,
  })
{}

/** Shared assertions for deterministic connector scenarios, not credentialed trading proof. */
export const verifyOrderState = (input: unknown, expected: OrderRef) =>
  Effect.gen(function*() {
    const state = yield* Schema
      .decodeUnknownEffect(OrderState)(input, { onExcessProperty: "error" })
      .pipe(
        Effect.mapError(() =>
          new ContractViolation({
            message: "Broker state violates the canonical wire contract",
          })
        ),
      )
    if (
      state.venue !== expected.venue
      || state.accountId !== expected.accountId
      || state.instrument.venue !== expected.instrument.venue
      || state.instrument.id !== expected.instrument.id
      || state.clientOrderId !== expected.clientOrderId
      || (expected.venueOrderId !== null && state
            .venueOrderId !== expected.venueOrderId)
    ) {
      return yield* Effect.fail(
        new ContractViolation({
          message: "Broker state changed account, instrument or order identity",
        }),
      )
    }
    const filled = new Decimal(state.filledQuantity)
    const remaining = new Decimal(state.remainingQuantity)
    if (!filled.plus(remaining).eq(state.requestedQuantity)) {
      return yield* Effect.fail(
        new ContractViolation({
          message:
            "Filled and remaining quantities do not conserve requested quantity",
        }),
      )
    }
    if (filled.isZero() && state.averageFillPrice !== null) {
      return yield* Effect.fail(
        new ContractViolation({
          message:
            "An unfilled acknowledgement cannot claim an average fill price",
        }),
      )
    }
    if (state.status === "filled" && !remaining.isZero()) {
      return yield* Effect.fail(
        new ContractViolation({
          message: "Filled status retains an unfilled remainder",
        }),
      )
    }
    if (state.status === "partial" && (filled.isZero() || remaining.isZero())) {
      return yield* Effect.fail(
        new ContractViolation({
          message:
            "Partial status needs both a fill and an outstanding remainder",
        }),
      )
    }
    return state
  })

/** Query exactly once; unknown broker history never authorizes resubmission. */
export const reconcileScenario = (adapter: BrokerAdapter, expected: OrderRef) =>
  adapter.reconcile(expected).pipe(
    Effect.flatMap((state) => verifyOrderState(state, expected)),
  )

/**
 * Deterministic venue-agnostic world each lane adapts from its own scripted transport.
 * The suite drives the canonical adapter contract only; lane-owned quirks (OKX signing,
 * IBKR end markers) stay in lane tests. No network access: every method is scripted.
 */
export interface BehaviorWorld {
  /** Tradable instrument the scripted venue qualifies, with real terms (tick/lot/multiplier). */
  readonly instrument: Instrument
  readonly accountId: string
  /** Alphanumeric id valid on both venues (OKX ≤32; IBKR orderRef). */
  readonly clientOrderId: (suffix: string) => string
  /** Fresh, currently valid order for the world's instrument and quote state. */
  prepare(): Promise<PreparedOrder>
  submit(order: PreparedOrder, clientOrderId: string): Promise<OrderState>
  cancel(ref: OrderRef, cancelRequestId: string): Promise<OrderState>
  reconcile(ref: OrderRef): Promise<OrderState>
  /** Venue side: the scripted exchange accepted the last write; returns its native order id. */
  venueAccept(clientOrderId: string): string
  venueFill(venueOrderId: string, quantity: string, price: string): void
  venueCancel(
    venueOrderId: string,
    filledQuantity: string,
    price: string | null,
  ): void
  /** Drop the transport after a write reached the venue wire but before any response. */
  breakTransport(): void
  restoreTransport(): void
  /** Quote/source timestamps become older than every freshness gate (then fresh again). */
  setStale(): void
  setFresh(): void
  /** Writes that actually reached the venue wire (placeOrder / trade:order POSTs). */
  submissions(): number
}

const violation = (message: string) => new ContractViolation({ message })
const expectOutcome = (
  error: unknown,
  code: string,
  outcome: "not_sent" | "unknown",
) => {
  const candidate = error as { code?: string; outcome?: string }
  if (candidate?.code !== code || candidate?.outcome !== outcome) {
    throw violation(
      `Expected ${code}/${outcome}, got ${candidate?.code ?? "?"}/${
        candidate?.outcome ?? "none"
      }`,
    )
  }
}
const refFor = (world: BehaviorWorld, state: OrderState): OrderRef => ({
  venue: world.instrument.venue,
  accountId: world.accountId,
  instrument: { venue: world.instrument.venue, id: world.instrument.id },
  clientOrderId: state.clientOrderId,
  venueOrderId: state.venueOrderId,
})

/**
 * The shared behavior contract both connector lanes execute from their own test entries:
 * acknowledgement is not a fill; cancel preserves fills; transport loss stays unknown and
 * never re-writes; lot/tick and staleness gates reject before the wire; account binding holds.
 */
export const behaviorContract = async (world: BehaviorWorld): Promise<void> => {
  const venue = world.instrument.venue
  // 1. Acknowledgement is a prompt unfilled state, never a synthesized fill.
  const ack = await world.submit(
    await world.prepare(),
    world.clientOrderId("S1"),
  )
  const checkedAck = await Effect.runPromise(
    verifyOrderState(ack, refFor(world, ack)),
  )
  if (
    !["submitting", "working"].includes(checkedAck.status)
    || checkedAck.filledQuantity !== "0"
    || checkedAck.averageFillPrice !== null
  ) {
    throw violation(
      "An acknowledgement must be an unfilled working state without an average price",
    )
  }
  if (world.submissions() !== 1) {
    throw violation("One submit must reach the venue exactly once")
  }

  // 2. A cancel racing a partial fill preserves cumulative fills.
  const racing = await world.submit(
    await world.prepare(),
    world.clientOrderId("S2"),
  )
  if (world.submissions() !== 2) {
    throw violation("Each dispatch must reach the venue exactly once")
  }
  const racingId = racing.venueOrderId
    ?? world.venueAccept(world.clientOrderId("S2"))
  const half = new Decimal(racing.requestedQuantity).div(2).toString()
  world.venueFill(racingId, half, "9.5")
  const partial = await Effect.runPromise(
    verifyOrderState(
      await world.reconcile(refFor(world, racing)),
      refFor(world, racing),
    ),
  )
  if (partial.status !== "partial" || partial.averageFillPrice === null) {
    throw violation(
      "A scripted partial fill must reconcile as partial with a genuine average price",
    )
  }
  world.venueCancel(
    racingId,
    partial.filledQuantity,
    partial.averageFillPrice.amount,
  )
  const cancelAck = await world.cancel(
    refFor(world, racing),
    world.clientOrderId("S2c"),
  )
  if (!["cancel_pending", "canceled"].includes(cancelAck.status)) {
    throw violation(
      "Cancel must acknowledge or complete, never claim an instant fill",
    )
  }
  const canceled = await Effect.runPromise(
    verifyOrderState(
      await world.reconcile(refFor(world, racing)),
      refFor(world, racing),
    ),
  )
  if (
    canceled.status !== "canceled" || new Decimal(canceled.filledQuantity).eq(0)
  ) {
    throw violation(
      "Cancel after a partial fill must remain canceled while preserving cumulative fills",
    )
  }

  // 3. Transport loss after the venue accepted stays UNKNOWN and reconcile reads genuine records.
  const lost = await world.prepare()
  const lostId = world.clientOrderId("S3")
  world.breakTransport()
  let lostRef: OrderRef
  try {
    const state = await world.submit(lost, lostId)
    if (state.status !== "unknown") {
      throw violation(
        "A lost transport after send must surface an unknown state",
      )
    }
    lostRef = refFor(world, state)
  } catch (error) {
    expectOutcome(error, "TRANSPORT", "unknown")
    lostRef = {
      venue,
      accountId: world.accountId,
      instrument: { venue, id: world.instrument.id },
      clientOrderId: lostId,
      venueOrderId: world.venueAccept(lostId),
    }
  }
  world.restoreTransport()
  const recovered = await Effect.runPromise(
    verifyOrderState(await world.reconcile(lostRef), lostRef),
  )
  if (recovered.status !== "working" || recovered.filledQuantity !== "0") {
    throw violation(
      "Reconcile must restore genuine broker state without inventing fills",
    )
  }
  if (world.submissions() !== 3) {
    throw violation("Recovery must read records, never rewrite the order")
  }

  // 4. Quantity outside lot/min and price off tick reject before any wire write.
  const offLot = await world.prepare()
  try {
    await world.submit({
      ...offLot,
      quantity: new Decimal(world.instrument.lotSize).div(2).toString(),
    }, world.clientOrderId("S4"))
    throw violation(
      "Off-lot quantity must be rejected against the canonical terms",
    )
  } catch (error) {
    expectOutcome(error, "REJECTED", "not_sent")
  }
  if (world.submissions() !== 3) {
    throw violation("Rejected orders must never reach the venue")
  }

  // 5. Stale market data forbids new market risk (user-priced limits stay possible).
  const stale = await world.prepare()
  world.setStale()
  try {
    await world.submit(
      { ...stale, orderType: "market", limitPrice: null },
      world.clientOrderId("S5"),
    )
    throw violation("Stale data must block a market order")
  } catch (error) {
    expectOutcome(error, "STALE", "not_sent")
  }
  if (world.submissions() !== 3) {
    throw violation("Stale-gated orders must never reach the venue")
  }
  world.setFresh()

  // 6. Order identity is bound to the configured account.
  const foreign = await world.prepare()
  try {
    await world.submit(
      { ...foreign, accountId: `${world.accountId}-other` },
      world.clientOrderId("S6"),
    )
    throw violation("A foreign account binding must be refused")
  } catch (error) {
    expectOutcome(error, "PERMISSION", "not_sent")
  }
  if (world.submissions() !== 3) {
    throw violation("Foreign-account orders must never reach the venue")
  }
}
