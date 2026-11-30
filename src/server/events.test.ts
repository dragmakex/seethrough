/** @effect-diagnostics asyncFunction:skip-file */
// Direct callback harness for the native Bun WebSocket adapter, not a Promise domain API.
import type { ServerWebSocket } from "bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { createEvents, type EventsAdapter, type SocketData } from "./events"

interface VenueEvent {
  readonly type: string
  readonly requestId: string | null
  readonly code?: string
  readonly message?: string
}
interface VenueSocketFixture {
  readonly data: SocketData
  readonly events: EventsAdapter
  readonly sent: VenueEvent[]
  readonly ws: ServerWebSocket<SocketData>
}

const fixture = (): VenueSocketFixture => {
  const events = createEvents({
    brokers: new Map([["okx", {}]]),
    auth: { authorize: () => Effect.void },
    endCapture: () => {},
  } as never, {} as never)
  const sent: VenueEvent[] = []
  const data = events.data()
  data.sessionId = "account"
  return {
    data,
    events,
    sent,
    ws: {
      data,
      send: (value: string) => sent.push(JSON.parse(value) as VenueEvent),
      getBufferedAmount: () => 0,
      close: () => {},
    } as never,
  }
}

const select = async (socket: VenueSocketFixture, venue: string) => {
  socket.sent.length = 0
  socket.events.websocket.message!(
    socket.ws,
    JSON.stringify({
      type: "venue.select",
      venue,
    }),
  )
  // Yield to the adapter's synchronous Effect completion; no wall-clock guess.
  for (let i = 0; socket.data.processing && i < 100; i++) {
    await Promise.resolve()
  }
  expect(socket.data.processing).toBe(false)
  return socket.sent
}

test("default automatic routing does not discard an active capture", async () => {
  const socket = fixture()
  socket.data.requestId = "capture1"
  expect(await select(socket, "auto")).toEqual([])
  expect(socket.data.requestId).toBe("capture1")
  expect(socket.data.venue).toBeNull()
})

test("automatic routing is explicit, but real venue changes remain capture-locked", async () => {
  const socket = fixture()
  socket.data.sessionId = "account"
  socket.data.venue = "okx"
  expect(await select(socket, "auto")).toEqual([])
  expect(socket.data.venue).toBeNull()

  socket.data.requestId = "capture2"
  expect(await select(socket, "okx")).toEqual([{
    type: "error",
    requestId: null,
    code: "UNSUPPORTED",
    message: "Cannot switch to this venue during capture",
  }])
  expect(socket.data.requestId).toBe("capture2")
})

test("unknown venues have a correct idle error even with no active capture", async () => {
  const socket = fixture()
  expect(await select(socket, "unknown")).toContainEqual({
    type: "error",
    requestId: null,
    code: "UNSUPPORTED",
    message: "Venue is not registered",
  })
})

test("stale voice controls cannot discard a newer capture", async () => {
  const socket = fixture()
  socket.data.requestId = "current"
  await Effect.runPromise(socket.data.voice.start({
    type: "voice.start",
    requestId: "current",
    sampleRate: 16000,
    channels: 1,
    format: "s16le",
  }))
  await Effect.runPromise(socket.data.voice.frame(new Uint8Array([1, 0])))
  for (const type of ["voice.end", "voice.cancel"]) {
    socket.events.websocket.message!(
      socket.ws,
      JSON.stringify({ type, requestId: "old" }),
    )
    for (let i = 0; socket.data.processing && i < 100; i++) {
      await Promise.resolve()
    }
    expect(socket.data.processing).toBe(false)
    expect(socket.data.requestId).toBe("current")
    expect(socket.sent.at(-1)).toEqual({
      type: "error",
      requestId: "old",
      code: "VOICE_STATE",
      message: "Voice request ID mismatch",
    })
  }
  expect(await Effect.runPromise(socket.data.voice.end("current")))
    .toEqual(new Uint8Array([1, 0]))
})
