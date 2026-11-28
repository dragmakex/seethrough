import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { verifyOrderState } from "./index"

const ref = {
  venue: "okx",
  accountId: "offline-account",
  instrument: { venue: "okx", id: "BTC-USDT" },
  clientOrderId: "offline1",
  venueOrderId: "17",
}
const state = {
  ...ref,
  status: "canceled",
  requestedQuantity: "2",
  filledQuantity: "0.75",
  remainingQuantity: "1.25",
  averageFillPrice: { amount: "5.125", currency: "USDT" },
  updatedAt: 1,
  reason: null,
}

test("cancellation preserves actual fills, including exact fractional quantities", async () => {
  expect(await Effect.runPromise(verifyOrderState(state, ref))).toMatchObject({
    status: "canceled",
    filledQuantity: "0.75",
    remainingQuantity: "1.25",
  })
})

test("detects leaked account data and inconsistent broker quantities", async () => {
  for (
    const wrong of [
      { ...state, accountId: "different-owner" },
      { ...state, instrument: { ...ref.instrument, id: "ETH-USDT" } },
      { ...state, remainingQuantity: "2" },
      { ...state, status: "filled" },
      {
        ...state,
        status: "working",
        filledQuantity: "0",
        remainingQuantity: "2",
      },
    ]
  ) {
    await expect(Effect.runPromise(verifyOrderState(wrong, ref)))
      .rejects
      .toThrow()
  }
})

test("unknown outcome stays unknown rather than becoming an invented fill", async () => {
  expect(
    await Effect.runPromise(
      verifyOrderState({
        ...state,
        status: "unknown",
        filledQuantity: "0",
        remainingQuantity: "2",
        averageFillPrice: null,
      }, ref),
    ),
  )
    .toMatchObject({
      status: "unknown",
      averageFillPrice: null,
      filledQuantity: "0",
    })
})
