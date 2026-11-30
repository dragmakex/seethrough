import {
  AudioInputSource,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk"
import type { EventConnection } from "./api"
import { MAX_VOICE_MS, PcmBudget } from "./input"

export type VoicePhase = "idle" | "opening" | "listening" | "thinking"
interface Capture {
  readonly requestId: string
  readonly budget: PcmBudget
  readonly source: AudioInputSource
}
export type VoiceBridge = Pick<EvenAppBridge, "audioControl">
export type VoiceTransport = Pick<EventConnection, "ready" | "control" | "pcm">

/** SDK/network edge owns exactly one utterance, discarding all frames after stop. */
export class NativeVoice {
  private capture: Capture | null = null
  private timeout: number | undefined
  private micChain: Promise<void> = Promise.resolve()
  private stopping: Promise<void> | null = null
  private lateFrameEvents = 0
  private phase: VoicePhase = "idle"
  private enabled = true
  constructor(
    private readonly bridge: VoiceBridge,
    private readonly connection: VoiceTransport,
    private readonly onPhase: (
      phase: VoicePhase,
      requestId: string | null,
    ) => void,
    private readonly onError: (message: string) => void,
  ) {}
  get recording(): boolean {
    return this.capture !== null
  }
  get busy(): boolean {
    return this.capture !== null || this.stopping !== null
  }
  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  async start(
    requestId: string,
    source = AudioInputSource.Glasses,
  ): Promise<void> {
    if (this.stopping) await this.stopping
    if (this.capture) return
    if (!this.enabled) {
      throw new Error("Microphone is disabled while the plugin is inactive")
    }
    if (!this.connection.ready) {
      throw new Error("Pair and connect before starting the microphone")
    }
    const capture: Capture = {
      requestId,
      source,
      budget: new PcmBudget(Date.now()),
    }
    this.capture = capture
    this.phase = "opening"
    this.onPhase(this.phase, requestId)
    try {
      this.connection.control({
        type: "voice.start",
        requestId,
        sampleRate: 16000,
        channels: 1,
        format: "s16le",
      })
      this.timeout = window.setTimeout(() => {
        void this.stop(false)
      }, MAX_VOICE_MS)
      this.micChain = this.micChain.then(async () => {
        if (this.capture !== capture) return
        if (!await this.bridge.audioControl(true, source)) {
          throw new Error("Microphone permission or device capture unavailable")
        }
      })
      await this.micChain
      if (this.capture !== capture) return
      this.phase = "listening"
      this.onPhase(this.phase, requestId)
    } catch (error) {
      await this.stop(true)
      this.onError(error instanceof Error ? error.message : "Microphone failed")
    }
  }

  frame(pcm: Uint8Array, source: string): void {
    if (this.stopping) {
      this.lateFrameEvents++
      return
    }
    const capture = this.capture
    if (!capture || this.phase !== "listening" || source !== capture.source) {
      return
    }
    if (!capture.budget.accept(pcm, Date.now())) {
      void this.stop(true)
      this.onError("Invalid or over-limit audio; utterance discarded")
      return
    }
    try {
      this.connection.pcm(pcm)
    } catch (error) {
      void this.stop(true)
      this.onError(
        error instanceof Error ? error.message : "Audio stream failed",
      )
    }
  }

  async stop(cancel: boolean): Promise<void> {
    const capture = this.capture
    this.capture = null // late frames are ignored before any awaited SDK call
    clearTimeout(this.timeout)
    this.timeout = undefined
    if (!capture) {
      await this.stopping
      return
    }
    // Register closing before finishStop publishes idle/thinking.
    const finishing = this.micChain.catch(() => {}).then(() =>
      this.finishStop(capture, cancel)
    )
    this.stopping = finishing
    await finishing
    if (this.stopping === finishing) this.stopping = null
  }

  private async finishStop(capture: Capture, cancel: boolean): Promise<void> {
    const discard = cancel || !capture.budget.byteLength
    this.phase = discard ? "idle" : "thinking"
    this.onPhase(this.phase, capture.requestId)
    let stopped = true
    this.micChain = this.micChain.catch(() => {}).then(async () => {
      stopped = await this.bridge.audioControl(false, capture.source)
    })
    try {
      await this.micChain
      console.debug("SeeThrough microphone close", stopped)
      if (!stopped) {
        // The simulator may acknowledge falsely before draining delayed audio.
        // Accept only a silent window; continuing audio fails within 1.2 seconds.
        for (let attempt = 0; attempt < 6; attempt++) {
          this.lateFrameEvents = 0
          await new Promise<void>(resolve => window.setTimeout(resolve, 200))
          if (this.lateFrameEvents === 0) break
          if (attempt === 5) {
            throw new Error("Microphone remains active after stop was rejected")
          }
        }
      }
      if (this.connection.ready) {
        this.connection.control({
          type: discard ? "voice.cancel" : "voice.end",
          requestId: capture.requestId,
        })
      } else throw new Error("Voice connection lost; utterance discarded")
    } catch (error) {
      if (this.connection.ready) {
        this.connection.control({
          type: "voice.cancel",
          requestId: capture.requestId,
        })
      }
      this.phase = "idle"
      this.onPhase(this.phase, null)
      this.onError(
        error instanceof Error ? error.message : "Microphone stop failed",
      )
    }
  }
}
