import { type EvenHubEvent, OsEventTypeList } from "@evenrealities/even_hub_sdk"
import {
  type Review,
  VOICE_MAX_MS,
  VOICE_MAX_PCM_BYTES,
} from "../../../packages/contracts/src/platform"

export type NativeInput =
  | {
    readonly kind: "audio"
    readonly pcm: Uint8Array
    readonly source: string
  }
  | { readonly kind: "press" | "release" | "back" | "suspend" | "resume" }
  | { readonly kind: "click" | "up" | "down"; readonly index: number | null }

/** Protobuf zero is CLICK only inside a real input envelope, never on audio. */
export function routeInput(
  event: EvenHubEvent,
  capturer = 3,
): NativeInput | null {
  if (event.audioEvent) {
    return {
      kind: "audio",
      pcm: event.audioEvent.audioPcm,
      source: event.audioEvent.source,
    }
  }
  const system = event.sysEvent
  const list = event.listEvent
  const text = event.textEvent
  const envelope = system ?? list ?? text
  if (!envelope || event.menuItemClickEvent) return null
  const container = list ?? text
  if (
    !system && container?.containerID !== undefined && container
        .containerID !== capturer
  ) return null
  const type = envelope.eventType ?? OsEventTypeList.CLICK_EVENT
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    return system
      ? { kind: "press" }
      : null
  }
  if (type === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) {
    return system
      ? { kind: "release" }
      : null
  }
  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) return { kind: "resume" }
  if (
    [
      OsEventTypeList.FOREGROUND_EXIT_EVENT,
      OsEventTypeList.ABNORMAL_EXIT_EVENT,
      OsEventTypeList.SYSTEM_EXIT_EVENT,
    ]
      .includes(type)
  ) return { kind: "suspend" }
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) return { kind: "back" }
  const index = list?.currentSelectItemIndex ?? null
  if (type === OsEventTypeList.CLICK_EVENT) return { kind: "click", index }
  if (type === OsEventTypeList.SCROLL_TOP_EVENT) return { kind: "up", index }
  if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
    return { kind: "down", index }
  }
  return null
}

export interface ResponseWindow {
  readonly requestId: string
  readonly activeRequestId: string | null
  readonly reviewOpen: boolean
  readonly captureOpen: boolean
  readonly appActive: boolean
}

/** Research and model proposals cannot displace a review, speech or a newer request. */
export function canPresentResponse(window: ResponseWindow): boolean {
  return window.appActive
    && window.requestId === window.activeRequestId
    && !window.reviewOpen
    && !window.captureOpen
}

/** Local deliberate-selection gate. It never authorizes remotely or changes terms. */
export class ReviewSelection {
  readonly review: Review
  readonly idempotencyKey: string
  private yes = false
  private consumed = false
  constructor(review: Review, idempotencyKey: string) {
    this.review = structuredClone(review)
    this.idempotencyKey = idempotencyKey
  }
  select(yes: boolean): void {
    if (!this.consumed) this.yes = yes
  }
  get selectedYes(): boolean {
    return this.yes
  }
  get pending(): boolean {
    return this.consumed
  }
  confirm(now: number): { token: string; ticketHash: string } | null {
    if (!this.yes || this.consumed || now >= this.review.expiresAt) return null
    this.consumed = true
    this.yes = false
    return { token: this.review.token, ticketHash: this.review.ticketHash }
  }
}

export const MAX_PCM_BYTES = VOICE_MAX_PCM_BYTES
export const MAX_VOICE_MS = VOICE_MAX_MS
/** Reject broken utterances; never truncate an odd/oversized frame into valid speech. */
export class PcmBudget {
  private bytes = 0
  constructor(readonly startedAt: number) {}
  accept(frame: Uint8Array, now: number): boolean {
    if (
      !frame.byteLength || frame.byteLength % 2 || now - this
              .startedAt >= MAX_VOICE_MS || this
              .bytes + frame.byteLength > MAX_PCM_BYTES
    ) return false
    this.bytes += frame.byteLength
    return true
  }
  get byteLength(): number {
    return this.bytes
  }
}
