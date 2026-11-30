import {
  AudioInputSource,
  type EvenHubEvent,
  OsEventTypeList,
} from "@evenrealities/even_hub_sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { PlatformError } from "../../../packages/contracts/src/errors"
import type {
  AssistantResponse,
  PlatformState,
  Review,
} from "../../../packages/contracts/src/platform"
import { type CompanionStatus, LensRuntime } from "./runtime"
import type { ServerEvent } from "./api"
import { type Action, type Page, pages, reviewTerms } from "./views"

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
  event: (event: ServerEvent) => void
  input: (event: EvenHubEvent) => Promise<void>
  speak: () => Promise<void>
  action: (action: Action) => Promise<void>
  back: () => Promise<void>
  response: (response: AssistantResponse, requestId: string) => void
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
    onStatus: (connected: boolean) => void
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
    frame: (pcm: Uint8Array, source: string) => void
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
    onStatus: () => {},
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

test("a glasses gesture wakes a suspended app without running the gesture or opening audio", async () => {
  const { instance } = runtime()
  const microphone: boolean[] = []
  const connection = {
    ready: true,
    onStatus: () => {},
    selectVenue: () => {},
    control: () => {},
    pcm: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  inner(instance).nativeReady = true
  inner(instance).voice.bridge = {
    audioControl: async open => {
      microphone.push(open)
      return true
    },
  }
  inner(instance).voice.connection = connection
  inner(instance).connection = connection
  await instance.suspend()
  expect(inner(instance).active).toBe(false)

  await inner(instance).input({
    sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT },
  })
  expect(inner(instance).active).toBe(true)
  expect(microphone).toEqual([])
  expect(inner(instance).voice.recording).toBe(false)
  expect(inner(instance).page).not.toMatchObject({ title: "Unavailable" })
})

test("phone fallback capture is explicit and labeled, never glasses audio", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  inner(instance).applyState(baseState)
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
  const listening = inner(instance).page
  if (listening.kind !== "voice") throw new Error("Expected listening view")
  expect(listening.microphone).toBe("Phone fallback")
  await inner(instance).speakPhone()
  expect(inner(instance).voice.recording).toBe(false)
  expect(controls).toContainEqual(
    expect.objectContaining({ type: "voice.cancel" }),
  )
})

test("speech starts without selecting a venue or choosing the first venue", async () => {
  const { instance, statuses } = runtime()
  const controls: unknown[] = []
  inner(instance).nativeReady = true
  inner(instance).applyState(baseState)
  expect(statuses.at(-1)?.venue).toBe("auto")
  inner(instance).voice.bridge = { audioControl: async () => true }
  inner(instance).voice.connection = {
    ready: true,
    control: message => controls.push(message),
    pcm: () => {},
    selectVenue: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  await inner(instance).speak()
  expect(inner(instance).voice.recording).toBe(true)
  await inner(instance).speak()
  expect(inner(instance).voice.recording).toBe(false)
  expect(controls).toContainEqual(
    expect.objectContaining({ type: "voice.start" }),
  )
})

test("reconnect defers venue restoration through capture and pending microphone close", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  inner(instance).applyState(baseState)
  const selections: string[] = []
  const { promise: closed, resolve: finishClose } = Promise
    .withResolvers<void>()
  const connection = {
    ready: true,
    onStatus: inner(instance).connection.onStatus,
    selectVenue: (venue: string) => selections.push(venue),
    control: () => {},
    pcm: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  inner(instance).voice.bridge = {
    audioControl: async on => {
      if (!on) await closed
      return true
    },
  }
  inner(instance).voice.connection = connection
  inner(instance).connection = connection

  await inner(instance).speak()
  expect(inner(instance).voice.recording).toBe(true)
  connection.onStatus(true)
  expect(selections).toEqual([])

  const stopping = inner(instance).speak()
  await Promise.resolve()
  expect(inner(instance).voice.busy).toBe(true)
  connection.onStatus(true)
  expect(selections).toEqual([])
  finishClose()
  await stopping
  expect(inner(instance).voice.busy).toBe(false)
  connection.onStatus(true)
  expect(selections).toEqual([])

  instance.selectVenue("okx")
  expect(selections).toEqual(["okx"])
  await inner(instance).speak()
  expect(inner(instance).voice.recording).toBe(true)
  expect(inner(instance).voice.busy).toBe(true)
  await inner(instance).speak()
  expect(inner(instance).voice.busy).toBe(false)
})

test("a model answer stays visible after automatic routing resumes", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  inner(instance).applyState(baseState)
  let responseRequestId = ""
  const connection = {
    ready: true,
    onStatus: () => {},
    selectVenue: (venue: string) => {
      throw new Error(`Unexpected venue command: ${venue}`)
    },
    control: (message: unknown) => {
      const control = message as { type: string; requestId?: string }
      if (control.type === "voice.end") responseRequestId = control.requestId!
    },
    pcm: () => {},
    connect: () => {},
    disconnect: () => {},
  }
  inner(instance).voice.connection = connection
  inner(instance).connection = connection

  await inner(instance).speak()
  inner(instance).voice.frame(new Uint8Array([1, 0]), "glasses")
  await inner(instance).speak()
  expect(responseRequestId).not.toBe("")
  // Production model/STT callbacks arrive after microphone shutdown completes.
  inner(instance).response({
    kind: "text",
    text: "Validated server response fixture",
  }, responseRequestId)
  expect(inner(instance).page).toMatchObject({
    kind: "message",
    title: "SeeThrough",
    text: "Validated server response fixture",
  })
})

test("an empty STT result closes the request and presents a recoverable prompt", () => {
  const { instance, statuses } = runtime()
  inner(instance).activeRequest = "silent-speech"
  inner(instance).event({
    type: "transcript",
    requestId: "silent-speech",
    text: "",
  })
  inner(instance).event({
    type: "voice.status",
    requestId: "silent-speech",
    status: "idle",
  })
  expect(inner(instance).activeRequest).toBeNull()
  expect(inner(instance).page).toMatchObject({
    kind: "message",
    title: "No speech detected",
  })
  expect(statuses.at(-1)?.voice).toBe("idle")
})

test("Telegram pairing hands the true URL to phone setup and native results return home", async () => {
  const { instance, statuses } = runtime()
  inner(instance).activeRequest = "pair-request"
  const url = "https://t.me/SeeThroughBot?start=private_pair"
  inner(instance).response({
    kind: "telegram_pairing",
    url,
    expiresAt: Date.now() + 60_000,
    text: "Link Telegram",
  }, "pair-request")
  expect(statuses.at(-1)?.newsPairing?.url).toBe(url)
  expect(inner(instance).page).toMatchObject({
    kind: "message",
    title: "Link Telegram on phone",
  })
  const pairing = inner(instance).page
  if (pairing.kind !== "message") throw new Error("Expected phone handoff")
  expect(pairing.text).toContain("tap Start")
  expect(pairing.text).not.toContain(url)
  await inner(instance).back()
  expect(inner(instance).page).toEqual({ kind: "session", offset: 0 })
})

test("stale responses and spoken yes cannot displace an immutable default-NO review", () => {
  const { instance } = runtime()
  inner(instance).activeRequest = "latest"
  inner(instance).response({ kind: "text", text: "stale" }, "older")
  expect(inner(instance).activeRequest).toBe("latest")
  expect(inner(instance).page.kind).toBe("session")
  inner(instance).applyState({ ...baseState, review })
  inner(instance).response({ kind: "proposal", review }, "latest")
  expect(inner(instance).review?.selectedYes).toBe(false)
  inner(instance).activeRequest = "voice-yes"
  inner(instance).response({ kind: "text", text: "yes" }, "voice-yes")
  expect(inner(instance).page.kind).toBe("review")
  expect(inner(instance).review?.selectedYes).toBe(false)
})

test("adopting a browser-connected account clears prior reviews and results before reconnecting", async () => {
  const { instance, statuses } = runtime()
  const operations: string[] = []
  inner(instance).connection.disconnect = () => operations.push("disconnect")
  inner(instance).connection.connect = () => operations.push("connect")
  inner(instance).applyState({ ...baseState, review })
  inner(instance).dismissedReview.add("old-review")
  inner(instance).seenAlerts.add("old-alert")
  await instance.adoptSession()
  expect(operations).toEqual(["disconnect", "connect"])
  expect(inner(instance).state).toBeNull()
  expect(inner(instance).review).toBeNull()
  expect(inner(instance).page).toEqual({ kind: "session", offset: 0 })
  expect(inner(instance).dismissedReview.size).toBe(0)
  expect(inner(instance).seenAlerts.size).toBe(0)
  expect(statuses.at(-1)?.paired).toBe(true)
  expect(statuses.at(-1)?.venue).toBe("auto")
})

test("overlapping speech entries bind the active request to the sole microphone capture", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  const controls: Array<{ type: string; requestId: string }> = []
  inner(instance).voice.connection = {
    ready: true,
    control: message => controls.push(message as { type: string; requestId: string }),
    pcm: () => {}, selectVenue: () => {}, connect: () => {}, disconnect: () => {},
  }
  await Promise.all([inner(instance).speak(), inner(instance).speakPhone()])
  const starts = controls.filter(message => message.type === "voice.start")
  expect(starts).toEqual([{ type: "voice.start", requestId: inner(instance).activeRequest, sampleRate: 16000, channels: 1, format: "s16le" }])
  expect(inner(instance).page).toMatchObject({ kind: "voice", phase: "listening", microphone: "Phone fallback" })
  await inner(instance).voice.stop(true)
})

test("release during pending speech entry prevents a microphone opening afterward", async () => {
  const { instance } = runtime()
  inner(instance).nativeReady = true
  const microphone: boolean[] = []
  inner(instance).voice.bridge = { audioControl: async open => { microphone.push(open); return true } }
  const starting = inner(instance).speak()
  await inner(instance).input({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT } })
  await starting
  expect(inner(instance).voice.recording).toBe(false)
  expect(microphone).toEqual([])
  expect(inner(instance).activeRequest).toBeNull()
})

test("definitive pre-submit rejection unlocks speech but never retries the consumed approval", async () => {
  for (const code of ["EXPIRED", "REJECTED", "PERMISSION"]) {
    const { instance } = runtime()
    let confirmations = 0
    Object.assign(instance.api, {
      confirm: () => {
        confirmations++
        return Effect.fail(new PlatformError({ code, message: "Request rejected before submission" }))
      },
    })
    inner(instance).applyState({ ...baseState, review })
    inner(instance).page = { kind: "review", review, part: pages(reviewTerms(review), 145).length }
    inner(instance).review!.select(true)
    await inner(instance).action({ kind: "confirm" })
    expect(inner(instance).review).toBeNull()
    expect(inner(instance).page).toMatchObject({ kind: "message", title: "Review not authorized" })
    inner(instance).applyState({ ...baseState, review, seq: 2 })
    expect(inner(instance).page.kind).toBe("message")
    await inner(instance).action({ kind: "confirm" })
    expect(confirmations).toBe(1)
  }
})

test("ambiguous confirmation keeps the approval consumed until durable reconciliation", async () => {
  const { instance } = runtime()
  let confirmations = 0
  Object.assign(instance.api, {
    confirm: () => {
      confirmations++
      return Effect.fail(new PlatformError({ code: "TRANSPORT", message: "Connection lost" }))
    },
  })
  inner(instance).applyState({ ...baseState, review })
  inner(instance).page = { kind: "review", review, part: pages(reviewTerms(review), 145).length }
  inner(instance).review!.select(true)
  await expect(inner(instance).action({ kind: "confirm" })).rejects.toMatchObject({ code: "TRANSPORT" })
  expect(inner(instance).review?.selectedYes).toBe(false)
  await inner(instance).action({ kind: "confirm" })
  expect(confirmations).toBe(1)
  expect(inner(instance).review).not.toBeNull()
})

test("an expired-session logout cannot revoke an account connected while its microphone closes", async () => {
  const { instance } = runtime()
  const closing = Promise.withResolvers<void>()
  let revocations = 0
  Object.assign(instance.api, {
    sessionToken: null,
    revokeSession: () => {
      revocations++
      return Effect.void
    },
  })
  inner(instance).connection.connect = () => {}
  inner(instance).connection.disconnect = () => {}
  inner(instance).voice.stop = () => closing.promise
  const loggingOut = instance.logout()
  Object.assign(instance.api, { sessionToken: "new-account.session" })
  closing.resolve()
  await loggingOut
  expect(revocations).toBe(0)
  expect(instance.api.sessionToken).toBe("new-account.session")
})
