/** @effect-diagnostics asyncFunction:skip-file */
/** @effect-diagnostics globalTimers:skip-file */
/** @effect-diagnostics globalTimersInEffect:skip-file */
// Native Bun WS resource adapter: all timers are owned by SocketData and cleared on close/cancel.
import type { ServerWebSocket, WebSocketHandler } from "bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Text } from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import type { PlatformApplication } from "./application"
import { encodeJson, parseJson } from "./json"
import type { SttClient } from "./stt"
import {
  createVoice,
  type VoiceBuffer,
  voiceEndTimeoutMs,
  VoiceStart,
} from "./voice"

const Control = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("auth"),
    token: Schema.String.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({ type: Schema.Literal("venue.select"), venue: Text }),
  VoiceStart,
  Schema.Struct({
    type: Schema.Literals(["voice.end", "voice.cancel"]),
    requestId: Text,
  }),
  Schema.Struct({ type: Schema.Literal("ping") }),
])
export interface SocketData {
  sessionId: string | null
  venue: string | null
  voice: VoiceBuffer
  requestId: string | null
  processing: boolean
  closed: boolean
  controller: AbortController
  authTimer: Timer | undefined
  captureTimer: Timer | undefined
  ending: boolean
  queued: (string | Buffer<ArrayBufferLike>)[]
  queuedBytes: number
}
export interface EventsAdapter {
  data(): SocketData
  readonly websocket: WebSocketHandler<SocketData>
  refresh(): Promise<void>
  close(): void
}
export function createEvents(
  app: PlatformApplication,
  stt: SttClient,
): EventsAdapter {
  const sockets = new Set<ServerWebSocket<SocketData>>()
  const send = (ws: ServerWebSocket<SocketData>, value: unknown) => {
    if (ws.data.closed) return
    if (ws.getBufferedAmount() > 262144) {
      ws.close(1013, "Backpressure; reconnect for state")
      return
    }
    ws.send(encodeJson(value))
  }
  const cancel = (ws: ServerWebSocket<SocketData>) => {
    const data = ws.data
    data.voice.cancel()
    clearTimeout(data.captureTimer)
    data.captureTimer = undefined
    data.ending = false
    data.queued.length = 0
    data.queuedBytes = 0
    if (data.sessionId && data.requestId) {
      app.endCapture(
        data.sessionId,
        data.requestId,
      )
    }
    data.requestId = null
  }
  const publish = (ws: ServerWebSocket<SocketData>) =>
    Effect.gen(function*() {
      if (!ws.data.sessionId || ws.data.closed) return
      const state = yield* app.snapshot(ws.data.sessionId)
      send(ws, {
        type: "state",
        seq: state.seq,
        requestId: null,
        serverAt: state.serverAt,
        state,
      })
    })
  const run = (
    ws: ServerWebSocket<SocketData>,
    effect: Effect.Effect<void, PlatformError>,
  ) => {
    ws.data.processing = true
    void Effect
      .runPromise(
        effect.pipe(Effect.catch(error =>
          Effect.sync(() => {
            const requestId = ws.data.requestId
            cancel(ws)
            if (requestId) {
              send(ws, { type: "voice.status", requestId, status: "canceled" })
            }
            send(ws, {
              type: "error",
              requestId,
              code: error
                  .code === "SESSION_AUTH_REQUIRED"
                ? "AUTH_REQUIRED"
                : error
                    .code === "AUTH_REQUIRED"
                ? "BROKER_AUTH_REQUIRED"
                : error.code,
              message: error.message,
            })
            if (error.code === "SESSION_AUTH_REQUIRED") {
              ws.close(1008, "Authenticate again")
            }
          })
        )),
        {
          signal: ws
            .data
            .controller
            .signal,
        },
      )
      .catch(() => {})
      .finally(() => {
        ws.data.processing = false
        const next = ws.data.queued.shift()
        if (next !== undefined && !ws.data.closed) {
          ws.data.queuedBytes -= typeof next === "string"
            ? Buffer.byteLength(next)
            : next.byteLength
          message(ws, next)
        }
      })
  }
  const message = (
    ws: ServerWebSocket<SocketData>,
    value: string | Buffer<ArrayBufferLike>,
  ) => {
    if (ws.data.closed) return
    if (typeof value !== "string" && ws.data.ending) return
    if (ws.data.processing) {
      if (typeof value === "string") {
        try {
          const control = Schema.decodeUnknownSync(
            Schema.Struct({
              type: Schema.Literal("voice.cancel"),
              requestId: Text,
            }),
          )(parseJson(value), { onExcessProperty: "error" })
          if (control.requestId === ws.data.requestId) {
            cancel(ws)
            ws.data.controller.abort()
            ws.close(1000, "Voice canceled")
            return
          }
        } catch { /* Other controls enter the bounded ordered queue. */ }
      }
      const bytes = typeof value === "string"
        ? Buffer.byteLength(value)
        : value.byteLength
      if (ws.data.queued.length >= 32 || ws.data.queuedBytes + bytes > 256000) {
        cancel(ws)
        ws.close(1009, "Audio/control queue exceeded")
        return
      }
      ws.data.queued.push(
        typeof value === "string" ? value : Buffer.from(value),
      )
      ws.data.queuedBytes += bytes
      return
    }
    run(
      ws,
      Effect.gen(function*() {
        if (typeof value !== "string") {
          if (!ws.data.sessionId) {
            return yield* new PlatformError({
              code: "SESSION_AUTH_REQUIRED",
              message: "Authenticate before audio",
            })
          }
          yield* app.auth.authorize(ws.data.sessionId).pipe(
            Effect.mapError(error =>
              new PlatformError({
                code: "SESSION_AUTH_REQUIRED",
                message: error.message,
              })
            ),
          )
          yield* ws.data.voice.frame(
            new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
          )
          return
        }
        const control = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(Control)(parseJson(value), {
              onExcessProperty: "error",
            }),
          catch: () =>
            new PlatformError({
              code: "REJECTED",
              message: "Invalid WebSocket control",
            }),
        })
        if (control.type === "auth") {
          if (ws.data.sessionId) {
            return yield* new PlatformError({
              code: "REJECTED",
              message: "Socket already authenticated",
            })
          }
          ws.data.sessionId = (yield* app
            .auth
            .authenticate(control.token)
            .pipe(Effect.mapError(error =>
              new PlatformError({
                code: "SESSION_AUTH_REQUIRED",
                message: error.message,
              })
            )))
            .id
          clearTimeout(ws.data.authTimer)
          ws.data.authTimer = undefined
          yield* publish(ws)
          return
        }
        if (!ws.data.sessionId) {
          return yield* new PlatformError({
            code: "SESSION_AUTH_REQUIRED",
            message: "Authenticate first",
          })
        }
        yield* app.auth.authorize(ws.data.sessionId).pipe(
          Effect.mapError(error =>
            new PlatformError({
              code: "SESSION_AUTH_REQUIRED",
              message: error.message,
            })
          ),
        )
        if (control.type === "ping") {
          send(ws, { type: "pong" })
          return
        }
        if (control.type === "venue.select") {
          if (control.venue === (ws.data.venue ?? "auto")) return
          if (
            ws.data.requestId
            || (control.venue !== "auto" && !app.brokers.has(control.venue))
          ) {
            send(ws, {
              type: "error",
              requestId: null,
              code: "UNSUPPORTED",
              message: ws.data.requestId
                ? "Cannot switch to this venue during capture"
                : "Venue is not registered",
            })
            return
          }
          ws.data.venue = control.venue === "auto" ? null : control.venue
          return
        }
        if (
          (control.type === "voice.end" || control.type === "voice.cancel")
          && ws.data.requestId !== control.requestId
        ) {
          send(ws, {
            type: "error",
            requestId: control.requestId,
            code: "VOICE_STATE",
            message: "Voice request ID mismatch",
          })
          return
        }
        if (control.type === "voice.cancel") {
          cancel(ws)
          send(ws, {
            type: "voice.status",
            requestId: control.requestId,
            status: "canceled",
          })
          return
        }
        if (control.type === "voice.start") {
          yield* app.beginCapture(ws.data.sessionId, control.requestId)
          ws.data.requestId = control.requestId
          yield* ws.data.voice.start(control)
          ws.data.captureTimer = setTimeout(() => {
            const requestId = ws.data.requestId
            cancel(ws)
            send(ws, {
              type: "error",
              requestId,
              code: "VOICE_BOUNDS",
              message: "Eight-second capture limit reached; stream discarded",
            })
          }, voiceEndTimeoutMs)
          send(ws, {
            type: "voice.status",
            requestId: control.requestId,
            status: "listening",
          })
          return
        }
        if (control.type === "voice.end") {
          ws.data.ending = true
          const pcm = yield* ws.data.voice.end(control.requestId)
          clearTimeout(ws.data.captureTimer)
          ws.data.captureTimer = undefined
          send(ws, {
            type: "voice.status",
            requestId: control.requestId,
            status: "transcribing",
          })
          const wipe = Effect.sync(() => {
            pcm.fill(0)
          })
          const text = yield* stt.transcribe(pcm).pipe(Effect.ensuring(wipe))
          app.endCapture(ws.data.sessionId, control.requestId)
          send(ws, { type: "transcript", requestId: control.requestId, text })
          if (text) {
            send(ws, {
              type: "voice.status",
              requestId: control.requestId,
              status: "thinking",
            })
            const result = yield* app.respond(ws.data.sessionId, {
              text,
              venue: ws.data.venue ?? "auto",
              requestId: control.requestId,
            })
            send(ws, { type: "result", requestId: control.requestId, result })
          }
          ws.data.requestId = null
          ws.data.ending = false
          send(ws, {
            type: "voice.status",
            requestId: control.requestId,
            status: "idle",
          })
          yield* publish(ws)
        }
      }),
    )
  }
  return {
    data: () => ({
      sessionId: null,
      venue: null,
      voice: createVoice(),
      requestId: null,
      processing: false,
      closed: false,
      controller: new AbortController(),
      authTimer: undefined,
      captureTimer: undefined,
      ending: false,
      queued: [],
      queuedBytes: 0,
    }),
    websocket: {
      maxPayloadLength: 32768,
      backpressureLimit: 262144,
      closeOnBackpressureLimit: true,
      idleTimeout: 60,
      open: ws => {
        sockets.add(ws)
        ws.data.authTimer = setTimeout(() => {
          if (!ws.data.sessionId) ws.close(1008, "Authentication timeout")
        }, 5000)
      },
      message,
      close: ws => {
        ws.data.closed = true
        cancel(ws)
        ws.data.controller.abort()
        clearTimeout(ws.data.authTimer)
        sockets.delete(ws)
      },
    },
    refresh: async () => {
      for (const ws of sockets) {
        if (
          !ws.data.sessionId || ws.data.processing || ws
            .data
            .requestId || ws.data.closed
        ) continue
        await Effect
          .runPromise(
            publish(ws).pipe(Effect.catch(error =>
              Effect.sync(() => {
                send(ws, {
                  type: "error",
                  requestId: null,
                  code: error.code,
                  message: error.message,
                })
                if (error.code === "AUTH_REQUIRED") {
                  ws.close(1008, "Session expired")
                }
              })
            )),
            {
              signal: ws
                .data
                .controller
                .signal,
            },
          )
          .catch(() => {})
      }
    },
    close: () => {
      for (const ws of sockets) {
        cancel(ws)
        ws.close(1001, "Server stopping")
      }
    },
  }
}
