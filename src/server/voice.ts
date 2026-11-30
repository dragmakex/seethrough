import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Text } from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import {
  VOICE_MAX_MS,
  VOICE_MAX_PCM_BYTES,
} from "../../packages/contracts/src/platform"
export const VoiceStart = Schema.Struct({
  type: Schema.Literal("voice.start"),
  requestId: Text,
  sampleRate: Schema.Literal(16000),
  channels: Schema.Literal(1),
  format: Schema.Literal("s16le"),
})
// Audio is capped at the shared utterance limit; mic shutdown/transport may finish slightly later.
export const voiceEndTimeoutMs = VOICE_MAX_MS + 2_000
export class VoiceBuffer {
  private active: {
    requestId: string
    startedAt: number
    bytes: number
    frames: Uint8Array[]
  } | null = null
  constructor(private readonly now: () => number = Date.now) {}
  start(control: unknown): Effect.Effect<void, PlatformError> {
    return Effect.try({
      try: () => {
        const value = Schema.decodeUnknownSync(VoiceStart)(control, {
          onExcessProperty: "error",
        })
        if (this.active) {
          this.active = null
          throw new PlatformError({
            code: "VOICE_STATE",
            message: "An utterance is already open; stream discarded",
          })
        }
        this.active = {
          requestId: value.requestId,
          startedAt: this.now(),
          bytes: 0,
          frames: [],
        }
      },
      catch: error => {
        this.active = null
        return Schema.is(PlatformError)(error)
          ? error
          : new PlatformError({
            code: "VOICE_FORMAT",
            message: "Expected 16 kHz mono s16le voice.start",
          })
      },
    })
  }
  frame(pcm: Uint8Array): Effect.Effect<void, PlatformError> {
    return Effect.try({
      try: () => {
        const active = this.active
        if (!active) {
          throw new PlatformError({
            code: "VOICE_STATE",
            message: "Audio outside an utterance",
          })
        }
        if (
          !pcm.byteLength
          || pcm.byteLength % 2
          || pcm.byteLength > 32000
          || active.bytes + pcm.byteLength > VOICE_MAX_PCM_BYTES
          || active.frames.length >= 4000
          || this.now() - active.startedAt > VOICE_MAX_MS
        ) {
          this.active = null
          throw new PlatformError({
            code: "VOICE_BOUNDS",
            message: "Invalid, expired or oversized PCM stream discarded",
          })
        }
        active.frames.push(pcm.slice())
        active.bytes += pcm.byteLength
      },
      catch: error => {
        this.active = null
        return Schema.is(PlatformError)(error)
          ? error
          : new PlatformError({
            code: "VOICE_FORMAT",
            message: "Invalid PCM frame",
          })
      },
    })
  }
  end(requestId: string): Effect.Effect<Uint8Array, PlatformError> {
    return Effect.try({
      try: () => {
        const active = this.active
        this.active = null
        if (
          !active
          || active.requestId !== requestId
          || this.now() - active.startedAt > voiceEndTimeoutMs
        ) {
          throw new PlatformError({
            code: "VOICE_STATE",
            message: "No matching current utterance",
          })
        }
        const pcm = new Uint8Array(active.bytes)
        let offset = 0
        for (const frame of active.frames) {
          pcm.set(frame, offset)
          offset += frame.length
        }
        return pcm
      },
      catch: error =>
        Schema.is(PlatformError)(error)
          ? error
          : new PlatformError({
            code: "VOICE_STATE",
            message: "Cannot finalize utterance",
          }),
    })
  }
  cancel(requestId?: string): void {
    if (!requestId || this.active?.requestId === requestId) this.active = null
  }
}
export function createVoice(deps: { now?: () => number } = {}): VoiceBuffer {
  return new VoiceBuffer(deps.now)
}
