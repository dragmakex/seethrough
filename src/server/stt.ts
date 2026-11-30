/** @effect-diagnostics asyncFunction:skip-file */
// Multipart fetch is the private transcription adapter boundary.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { PlatformError } from "../../packages/contracts/src/errors"
import { type ModelFetch, readProviderJson } from "./model"
/** Exactly one WAV allocation; raw audio never leaves bounded memory except the private STT request. */
export function pcmToWav(pcm: Uint8Array): Uint8Array<ArrayBuffer> {
  if (pcm.byteLength > 256000 || pcm.byteLength % 2) {
    throw new PlatformError({
      code: "VOICE_BOUNDS",
      message: "Invalid PCM length",
    })
  }
  const wav = new Uint8Array(44 + pcm.byteLength)
  const view = new DataView(wav.buffer)
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i)
  }
  ascii(0, "RIFF")
  view.setUint32(4, 36 + pcm.byteLength, true)
  ascii(8, "WAVEfmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, "data")
  view.setUint32(40, pcm.byteLength, true)
  wav.set(pcm, 44)
  return wav
}
export interface SttClient {
  readonly transcribe: (pcm: Uint8Array) => Effect.Effect<string, PlatformError>
}
export function createStt(
  config: { baseUrl: string; model: string; apiKey?: string },
  deps: { fetch?: ModelFetch; timeoutMs?: number } = {},
): SttClient {
  let endpoint: string | undefined
  try {
    const url = new URL(config.baseUrl)
    if (
      ["http:", "https:"].includes(url.protocol) && !url.username && !url
        .password && !url
        .search && !url
        .hash && config
        .model
        .trim()
    ) endpoint = `${url.href.replace(/\/$/, "")}/audio/transcriptions`
  } catch { /* typed setup error at use */ }
  const deadline = Effect.sleep(deps.timeoutMs ?? 25_000).pipe(
    Effect.andThen(() =>
      Effect.fail(
        new PlatformError({
          code: "STT_TIMEOUT",
          message: "Transcription exceeded its 25-second deadline",
        }),
      )
    ),
  )
  return {
    transcribe: pcm =>
      // A deadline fails; raceFirst settles immediately and interrupts the provider.
      Effect.raceFirst(
        Effect.tryPromise({
          try: async signal => {
            if (!endpoint) {
              throw new PlatformError({
                code: "STT_SETUP",
                message: "Configure private STT_BASE_URL and STT_MODEL",
              })
            }
            const wav = pcmToWav(pcm)
            if (!pcm.length) return ""
            const form = new FormData()
            form.set(
              "file",
              new Blob([wav.buffer], { type: "audio/wav" }),
              "utterance.wav",
            )
            form.set("model", config.model)
            const response = await (deps.fetch ?? fetch)(endpoint, {
              method: "POST",
              body: form,
              signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
              headers: config.apiKey
                ? { Authorization: `Bearer ${config.apiKey}` }
                : {},
            })
            if (!response.ok) {
              throw new PlatformError({
                code: "STT_PROVIDER",
                message: `Transcription returned HTTP ${response.status}`,
              })
            }
            const result = await readProviderJson(response, 16000)
            const decoded = Schema.decodeUnknownSync(Schema.Struct({
              text: Schema
                .String
                .check(Schema.isMaxLength(4000)),
            }))(result)
            return decoded.text.trim()
          },
          catch: error =>
            Schema.is(PlatformError)(error)
              ? error
              : new PlatformError({
                code: "STT_TRANSPORT",
                message: "Transcription unavailable or invalid",
              }),
        }),
        deadline,
      ),
  }
}
