import {
  AudioEvent,
  List_ItemEvent,
  OsEventTypeList,
  Sys_ItemEvent,
  Text_ItemEvent,
} from "@evenrealities/even_hub_sdk"
import { describe, expect, test } from "bun:test"
import type { Review } from "../../../packages/contracts/src/platform"
import {
  canPresentResponse,
  MAX_PCM_BYTES,
  PcmBudget,
  ReviewSelection,
  routeInput,
} from "./input"

const review: Review = {
  id: "review-1",
  token: "secret",
  ticketHash: "immutable-hash",
  expiresAt: 30_000,
  createdAt: 0,
  venue: "okx",
  accountSuffix: "1234",
  environment: "demo",
  kind: "cancel",
  order: null,
  cancel: {
    venue: "okx",
    accountId: "demo-owner",
    instrument: { venue: "okx", id: "BTC-USDT" },
    clientOrderId: "client1",
    venueOrderId: "broker1",
    status: "working",
    requestedQuantity: "0.01",
    filledQuantity: "0",
    remainingQuantity: "0.01",
    averageFillPrice: null,
    updatedAt: 0,
    reason: null,
  },
  preview: null,
  warnings: [],
  defaultChoice: "NO",
}

describe("native input envelope", () => {
  test("audio and unknown envelopes cannot become taps, even with protobuf zero omitted", () => {
    expect(routeInput({})).toBeNull()
    const audioEvent = new AudioEvent({ audioPcm: new Uint8Array([0, 0]) })
    expect(routeInput({ audioEvent })).toEqual({
      kind: "audio",
      pcm: audioEvent.audioPcm,
      source: "glasses",
    })
    expect(
      routeInput({
        audioEvent,
        listEvent: new List_ItemEvent({ currentSelectItemIndex: 1 }),
      })
        ?.kind,
    )
      .toBe("audio")
    expect(routeInput({ textEvent: new Text_ItemEvent({ containerID: 3 }) }))
      .toEqual({ kind: "click", index: null })
    expect(routeInput({ textEvent: new Text_ItemEvent({ containerID: 2 }) }))
      .toBeNull()
  })
  test("PTT only comes from sysEvent, lifecycle and root back remain semantic", () => {
    expect(
      routeInput({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.LONG_PRESS_EVENT,
        }),
      }),
    )
      .toEqual({ kind: "press" })
    expect(
      routeInput({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT,
        }),
      }),
    )
      .toEqual({ kind: "release" })
    expect(
      routeInput({
        listEvent: new List_ItemEvent({
          eventType: OsEventTypeList.LONG_PRESS_EVENT,
        }),
      }),
    )
      .toBeNull()
    expect(
      routeInput({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.DOUBLE_CLICK_EVENT,
        }),
      }),
    )
      .toEqual({ kind: "back" })
    expect(
      routeInput({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.FOREGROUND_EXIT_EVENT,
        }),
      }),
    )
      .toEqual({ kind: "suspend" })
  })
})

describe("immutable default-NO approval selection", () => {
  test("requires deliberate YES and is single-use even if transport fails", () => {
    const selection = new ReviewSelection(review, "one-stable-key")
    expect(selection.confirm(1)).toBeNull()
    selection.select(true)
    expect(selection.confirm(2)).toEqual({
      token: "secret",
      ticketHash: "immutable-hash",
    })
    expect(selection.idempotencyKey).toBe("one-stable-key")
    selection.select(true)
    expect(selection.confirm(3)).toBeNull()
  })
  test("new review returns to NO; expiry never authorizes; original data cannot mutate the snapshot", () => {
    const original = { ...review, warnings: ["Original terms"] }
    const selection = new ReviewSelection(original, "key")
    original.warnings[0] = "Changed outside the review"
    expect(selection.review.warnings).toEqual(["Original terms"])
    selection.select(true)
    expect(selection.confirm(review.expiresAt)).toBeNull()
    expect(new ReviewSelection(review, "new-key").selectedYes).toBe(false)
  })
})

test("16kHz signed s16le utterance is bounded by even bytes, the shared byte budget and thirty seconds", () => {
  const budget = new PcmBudget(1000)
  expect(budget.accept(new Uint8Array(3), 1001)).toBe(false)
  expect(budget.accept(new Uint8Array(MAX_PCM_BYTES), 1002)).toBe(true)
  expect(budget.byteLength).toBe(MAX_PCM_BYTES)
  expect(budget.accept(new Uint8Array(2), 1003)).toBe(false)
  expect(new PcmBudget(1000).accept(new Uint8Array(2), 30_999)).toBe(true)
  expect(new PcmBudget(1000).accept(new Uint8Array(2), 31_000)).toBe(false)
  expect(new PcmBudget(1000).accept(new Uint8Array(), 1001)).toBe(false)
})

test("late model and research results never replace a review, capture, new request or suspended app", () => {
  const window = {
    requestId: "current",
    activeRequestId: "current",
    reviewOpen: false,
    captureOpen: false,
    appActive: true,
  }
  expect(canPresentResponse(window)).toBe(true)
  expect(canPresentResponse({ ...window, reviewOpen: true })).toBe(false)
  expect(canPresentResponse({ ...window, captureOpen: true })).toBe(false)
  expect(canPresentResponse({ ...window, requestId: "superseded" })).toBe(false)
  expect(canPresentResponse({ ...window, appActive: false })).toBe(false)
  expect(canPresentResponse({ ...window, activeRequestId: null })).toBe(false)
})
