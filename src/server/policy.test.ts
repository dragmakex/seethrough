/** @effect-diagnostics asyncFunction:skip-file */
import { afterEach, describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import type {
  BrokerAdapter,
  Instrument,
  OrderState,
} from "../../packages/contracts/src/broker"
import { AdapterError } from "../../packages/contracts/src/broker"
import { createAuthentication } from "./auth"
import { createPolicy } from "./policy"
import { createStore, type TradingStore } from "./store"

const stores: TradingStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})
const run = Effect.runPromise
function harness() {
  let time = 1_800_000_000_000,
    serial = 0,
    submits = 0,
    cancels = 0,
    quoteFails = false,
    unknown = false,
    mismatch = false
  const store = createStore(":memory:")
  stores.push(store)
  const now = () => time, id = () => `fixture${++serial}`
  store
    .db
    .query(
      "INSERT INTO sessions(id,token_hash,created_at,expires_at) VALUES('owner','owner-hash',?,?)",
    )
    .run(time, time + 86400000)
  const instrument: Instrument = {
    venue: "fixture",
    id: "EXACT",
    symbol: "EXACT",
    name: "Exact stock",
    kind: "stock",
    quantityUnit: "share",
    priceCurrency: "USD",
    settlementCurrency: "USD",
    tickSize: "0.01",
    lotSize: "1",
    minQuantity: "1",
    contractValue: "1",
    contractValueCurrency: "USD",
    option: null,
    orderTypes: ["limit", "market"],
  }
  const state: OrderState = {
    venue: "fixture",
    accountId: "paper-owned",
    instrument: { venue: instrument.venue, id: instrument.id },
    clientOrderId: "existing",
    venueOrderId: "17",
    status: "working",
    requestedQuantity: "10",
    filledQuantity: "0",
    remainingQuantity: "10",
    averageFillPrice: null,
    updatedAt: time,
    reason: null,
  }
  const quote: BrokerAdapter["quote"] = () =>
    quoteFails
      ? Effect.fail(
        new AdapterError({
          code: "NO_DATA",
          message: "No quote",
          outcome: null,
        }),
      )
      : Effect.succeed({
        instrument: { venue: instrument.venue, id: instrument.id },
        bid: "9.99",
        ask: "10",
        last: "10",
        currency: "USD",
        mode: "live",
        sourceAt: time,
        receivedAt: time,
        marketOpen: true,
      })
  const broker: BrokerAdapter = {
    capabilities: {
      venue: "fixture",
      label: "Fixture paper",
      environment: "paper",
      kinds: ["stock"],
      canRead: true,
      canPlace: true,
      canCancel: true,
    },
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    search: () => Effect.succeed([instrument]),
    quote,
    account: () =>
      Effect.succeed({
        venue: "fixture",
        accountId: "paper-owned",
        environment: "paper",
        equity: { amount: "1000", currency: "USD" },
        available: [{ amount: "1000", currency: "USD" }],
        dayPnl: null,
        receivedAt: time,
      }),
    positions: () =>
      Effect.succeed([{
        instrument,
        quantity: "10",
        averageCost: null,
        unrealizedPnl: null,
        greeks: null,
        receivedAt: time,
      }]),
    orders: () => Effect.succeed([state]),
    preview: order =>
      quote(instrument).pipe(Effect.map(value => ({
        order,
        quote: value,
        maximumOutlay: order.side === "buy"
          ? {
            amount: String(
              Number(order.quantity) * Number(order.limitPrice ?? "10"),
            ),
            currency: "USD",
          }
          : null,
        projectedQuantity: order
            .side === "buy"
          ? order.quantity
          : "0",
        warnings: [],
      }))),
    submit: (order, clientOrderId) =>
      Effect.suspend(() => {
        submits++
        return unknown
          ? Effect.fail(
            new AdapterError({
              code: "TRANSPORT",
              message: "Response lost",
              outcome: "unknown",
            }),
          )
          : Effect.succeed({
            ...state,
            clientOrderId,
            requestedQuantity: order.quantity,
            remainingQuantity: order.quantity,
          })
      }),
    cancel: ref =>
      Effect.sync(() => {
        cancels++
        return { ...state, ...ref, status: "canceled" as const }
      }),
    reconcile: ref =>
      Effect.succeed({
        ...state,
        ...ref,
        accountId: mismatch ? "unowned-account" : ref.accountId,
        status: "unknown" as const,
        reason: "History gap",
      }),
  }
  const policy = createPolicy({
    store,
    brokers: new Map([["fixture", broker]]),
    now,
    id,
    token: () => `approval-${id()}`,
    usdValue: (_, money) => Effect.succeed(money),
  })
  const intent = {
    kind: "place" as const,
    instrument: { venue: "fixture", id: "EXACT" },
    side: "sell" as const,
    quantity: { kind: "units" as const, value: "6" },
    orderType: "limit" as const,
    limitPrice: "10",
  }
  return {
    store,
    policy,
    intent,
    now,
    id,
    counts: () => ({ submits, cancels }),
    expire: () => {
      time += 31000
    },
    noQuote: () => {
      quoteFails = true
    },
    loseResponse: () => {
      unknown = true
    },
    mismatchIdentity: () => {
      mismatch = true
    },
  }
}
describe("durable default-NO trading authorization", () => {
  test("validates token before consuming and serializes duplicate confirms to one dispatch", async () => {
    const h = harness(), review = await run(h.policy.propose("owner", h.intent))
    expect(review.defaultChoice).toBe("NO")
    await expect(
      run(h
        .policy
        .confirm("owner", review.id, {
          token: "wrong",
          ticketHash: review.ticketHash,
        }, "confirm-key")),
    )
      .rejects
      .toThrow()
    const [one, two] = await Promise.all([
      run(h.policy.confirm("owner", review.id, review, "confirm-key")),
      run(h.policy.confirm("owner", review.id, review, "confirm-key")),
    ])
    expect(one.id).toBe(two.id)
    expect(one.state.status).toBe("working")
    expect(one.state.averageFillPrice).toBeNull()
    expect(h.counts().submits).toBe(1)
    expect(h.store.proposal(review.id)?.review).not.toContain(review.token)
  })
  test("reserves owned units and keeps UNKNOWN across restart without a repeat submission", async () => {
    const h = harness(), review = await run(h.policy.propose("owner", h.intent))
    h.loseResponse()
    const receipt = await run(
      h.policy.confirm("owner", review.id, review, "unknown-key"),
    )
    expect(receipt.state.status).toBe("unknown")
    h.store.recover()
    await run(h.policy.reconcile())
    const replay = await run(
      h.policy.confirm("owner", review.id, review, "unknown-key"),
    )
    expect(replay.id).toBe(receipt.id)
    expect(h.counts().submits).toBe(1)
    await expect(run(h.policy.propose("owner", h.intent))).rejects.toThrow()
  })
  test("prevents concurrent approved oversell and rejects expired reviews", async () => {
    const h = harness(), first = await run(h.policy.propose("owner", h.intent))
    await run(h.policy.confirm("owner", first.id, first, "reserve-key"))
    await expect(run(h.policy.propose("owner", h.intent))).rejects.toThrow()
    const remaining = await run(
      h.policy.propose("owner", {
        ...h.intent,
        quantity: { kind: "units", value: "4" },
      }),
    )
    h.expire()
    await expect(
      run(h.policy.confirm("owner", remaining.id, remaining, "expired-key")),
    )
      .rejects
      .toThrow()
    expect(h.counts().submits).toBe(1)
  })
  test("does not round a near-lot-boundary budget into a larger purchase", async () => {
    const h = harness()
    const review = await run(
      h.policy.propose("owner", {
        ...h.intent,
        side: "buy",
        quantity: {
          kind: "budget",
          value: { amount: "0.999999999999999999999", currency: "USD" },
        },
        limitPrice: "0.01",
      }),
    )
    expect(review.order?.quantity).toBe("99")
    expect(review.preview?.maximumOutlay?.amount).toBe("0.99")
    expect(h.counts().submits).toBe(0)
  })
  test("identity mismatch keeps UNKNOWN with an operator reason and a deduplicated audit fact", async () => {
    const h = harness(), review = await run(h.policy.propose("owner", h.intent))
    h.loseResponse()
    const receipt = await run(
      h.policy.confirm("owner", review.id, review, "identity-key"),
    )
    h.mismatchIdentity()
    await run(h.policy.reconcile())
    await run(h.policy.reconcile())
    const observed = await run(h.policy.receipt("owner", receipt.id))
    expect(observed.state.status).toBe("unknown")
    expect(observed.state.reason).toContain("identity mismatch")
    expect(observed.state.reason).toContain("operator verification required")
    expect(
      h
        .store
        .db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) n FROM audit_events WHERE kind='reconcile_error' AND reference=?",
        )
        .get(receipt.id)
        ?.n,
    )
      .toBe(1)
    expect(h.counts().submits).toBe(1)
  })
  test("cancels an owned working order without quote data through a separate approval", async () => {
    const h = harness()
    h.noQuote()
    const review = await run(
      h.policy.propose("owner", {
        kind: "cancel",
        instrument: h.intent.instrument,
        venueOrderId: "17",
      }),
    )
    expect(h.counts()).toEqual({ submits: 0, cancels: 0 })
    const result = await run(
      h.policy.confirm("owner", review.id, review, "cancel-key"),
    )
    expect(result.state.status).toBe("canceled")
    expect(h.counts().cancels).toBe(1)
  })
})
describe("owner pairing", () => {
  test("hashes tokens, consumes a code once, and revocation prevents reuse", async () => {
    const h = harness(),
      auth = createAuthentication(h.store, h.now, h.id),
      pairing = await run(auth.issuePairing())
    const pair = await run(auth.pair(pairing.code, "source-one")),
      session = await run(auth.authenticate(pair.token))
    expect(
      h
        .store
        .db
        .query<{ token_hash: string }, [string]>(
          "SELECT token_hash FROM sessions WHERE id=?",
        )
        .get(session.id)
        ?.token_hash,
    )
      .not
      .toBe(pair.token)
    await expect(run(auth.pair(pairing.code, "source-two"))).rejects.toThrow()
    await run(auth.revoke(session.id))
    await expect(run(auth.authenticate(pair.token))).rejects.toThrow()
  })
  test("limits failed attempts independently of the pairing code", async () => {
    const h = harness(),
      auth = createAuthentication(h.store, h.now, h.id),
      pairing = await run(auth.issuePairing())
    for (let i = 0; i < 5; i++) {
      await expect(run(auth.pair("invalid", "abusive")))
        .rejects
        .toThrow()
    }
    await expect(run(auth.pair(pairing.code, "abusive"))).rejects.toThrow()
    expect((await run(auth.pair(pairing.code, "other"))).token).toMatch(
      /^[\w-]+$/,
    )
  })
})
