import { AudioInputSource } from "@evenrealities/even_hub_sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import type {
  PlatformState,
  Review,
} from "../../../packages/contracts/src/platform"
import { type CompanionStatus, LensRuntime } from "./runtime"

const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
beforeAll(() => {
  Object.defineProperty(globalThis, "window", {
    value: globalThis,
    configurable: true,
  })
})
afterAll(() => {
  if (previousWindow) {
    Object.defineProperty(globalThis, "window", previousWindow)
  } else Reflect.deleteProperty(globalThis, "window")
})

const now = 1_800_000_000_000
const venueCapability = {
  venue: "okx",
  label: "OKX Demo",
  environment: "demo" as const,
  kinds: ["spot" as const],
  canRead: true,
  canPlace: true,
  canCancel: true,
}
const baseState: PlatformState = {
  seq: 1,
  serverAt: now,
  venues: [venueCapability],
  accounts: [],
  positions: [],
  orders: [],
  review: null,
  receipt: null,
  presentation: null,
  news: [],
  alerts: [],
  readiness: [{ venue: "okx", ready: true, reason: null }],
}
const review: Review = {
  id: "rev-1",
  token: "token",
  ticketHash: "hash",
  createdAt: 0,
  expiresAt: now + 25_000,
  venue: "okx",
  accountSuffix: "wner",
  environment: "demo",
  kind: "place",
  order: null,
  cancel: null,
  preview: null,
  warnings: [],
  defaultChoice: "NO",
}

const bridgeStub = {
  audioControl: async () => true,
  onEvenHubEvent: () => () => {},
  createStartUpPageContainer: async () => {
    throw new Error("display is not exercised in runtime tests")
  },
} as never

function runtime(state: PlatformState = baseState) {
  const statuses: CompanionStatus[] = []
  const storage = new Map<string, string>()
  const api = {
    origin: "https://backend.test",
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    sessionToken: "token",
    snapshot: () => Effect.succeed(state),
    reject: () => Effect.succeed({ ok: true }),
    deleteAlert: () => Effect.succeed({ ok: true }),
    newsReads: () => Effect.succeed([]),
  } as never
  const instance = new LensRuntime(api as never, bridgeStub, {
    bytes: new Uint8Array([0]),
    width: 24,
    height: 24,
  }, status => statuses.push(status))
  return { instance, statuses }
}
type LensInternals = {
  applyState: (state: PlatformState) => void
  speakPhone: () => Promise<void>
  state: PlatformState | null
  stateSequence: number
  page: Page
  review: {
    review: { id: string }
    selectedYes: boolean
    select: (yes: boolean) => void
    confirm: (now: number) => { token: string; ticketHash: string } | null
  } | null
  dismissedReview: Set<string>
  seenAlerts: Set<string>
  active: boolean
  nativeReady: boolean
  voiceSource: AudioInputSource
  activeRequest: string | null
  connection: {
    ready: boolean
    selectVenue: (venue: string) => void
    control: (action: unknown) => void
    pcm: (chunk: unknown) => void
    connect: () => void
    disconnect: () => void
  }
  voice: {
    bridge: {
      audioControl: (on: boolean, source?: unknown) => Promise<boolean>
    }
    connection: {
      ready: boolean
      control: (message: unknown) => void
      pcm: () => void
      selectVenue: (venue: string) => void
      connect: () => void
      disconnect: () => void
    }
    readonly recording: boolean
    stop: (cancel: boolean) => Promise<void>
  }
}
const inner = (instance: LensRuntime) => instance as unknown as LensInternals

test("state reviews open with NO selected and need a deliberate yes before any token", () => {
  const { instance } = runtime()
  inner(instance).applyState({ ...baseState, review })
  const selected = inner(instance).review
  expect(selected?.review.id).toBe("rev-1")
  expect(selected?.selectedYes).toBe(false)
  expect(selected?.confirm(now)).toBeNull()
  selected?.select(true)
  const approval = selected?.confirm(now)
  expect(approval).toEqual({ token: "token", ticketHash: "hash" })
  expect(selected?.confirm(now)).toBeNull()
})

test("triggered alerts open once, only while idle, and never displace a review", () => {
  const { instance } = runtime()
  const alertState = {
    ...baseState,
    alerts: [{
      id: "a1",
      instrument: { venue: "okx", id: "BTC-USDT" },
      direction: "above" as const,
      price: "1",
      triggeredAt: 5,
      quote: null,
    }],
  }
  inner(instance).applyState(alertState)
  expect(inner(instance).page.kind).toBe("message")
  expect(inner(instance).page.title).toBe("Price alert")
  inner(instance).applyState({ ...alertState, seq: 2 })
  expect(inner(instance).seenAlerts.has("a1")).toBe(true)
  const withReview = runtime()
  inner(withReview.instance).applyState({ ...baseState, review, seq: 3 })
  inner(withReview.instance).applyState({ ...alertState, seq: 4 })
  expect(inner(withReview.instance).page.kind).toBe("review")
  expect(inner(withReview.instance).seenAlerts.has("a1")).toBe(false)
})

test("stale sequences cannot replace newer state or reopen dismissed reviews", () => {
  const { instance } = runtime()
  inner(instance).dismissedReview.add("rev-1")
  inner(instance).applyState({ ...baseState, review, seq: 9 })
  expect(inner(instance).page.kind).toBe("session")
  inner(instance).applyState({
    ...baseState,
    review: { ...review, id: "rev-2" },
    seq: 4,
  })
  expect(inner(instance).stateSequence).toBe(9)
  expect(inner(instance).state.review?.id).toBe("rev-1")
})

test("suspend disables capture and resume reloads the authenticated snapshot", async () => {
  const { instance, statuses } = runtime()
  // Detach the real socket transport; only lifecycle and snapshot behavior run here.
  inner(instance).connection = {
    ready: false,
    selectVenue: () => {},
    control: () => {},
    pcm: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  await instance.suspend()
  expect(inner(instance).active).toBe(false)
  instance.resume()
  expect(inner(instance).active).toBe(true)
  // resume reloads asynchronously; await the same public snapshot path deterministically.
  await instance.snapshot()
  expect(inner(instance).state?.seq).toBe(1)
  const latest = statuses.at(-1)
  expect(latest?.state?.seq).toBe(1)
})

test("phone fallback capture is explicit and labeled, never glasses audio", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  inner(instance).applyState(baseState)
  instance.selectVenue("okx")
  const controls: unknown[] = []
  // Stub only the transport edges; the real voice lifecycle and its phase labeling run.
  inner(instance).voice.bridge = { audioControl: async () => true }
  inner(instance).voice.connection = {
    ready: true,
    control: (message: unknown) => controls.push(message),
    pcm: () => {},
    selectVenue: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  await inner(instance).speakPhone()
  expect(inner(instance).voice.recording).toBe(true)
  expect(inner(instance).voiceSource).toBe(AudioInputSource.Phone)
  expect(controls).toContainEqual({
    type: "voice.start",
    requestId: inner(instance).activeRequest,
    sampleRate: 16000,
    channels: 1,
    format: "s16le",
  })
  expect(inner(instance).page.kind).toBe("voice")
  expect(inner(instance).page.microphone).toBe("Phone fallback")
  await inner(instance).voice.stop(false)
})
