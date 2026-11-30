import { AudioInputSource } from "@evenrealities/even_hub_sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { NativeVoice, type VoiceBridge, type VoiceTransport } from "./voice"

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

test("only explicit capture sends unchanged s16le bytes and release drops late frames", async () => {
  const microphone: boolean[] = []
  const controls: unknown[] = []
  const frames: Uint8Array[] = []
  const errors: string[] = []
  const bridge: VoiceBridge = {
    async audioControl(open, source) {
      microphone.push(open)
      if (open) expect(source).toBe(AudioInputSource.Glasses)
      return true
    },
  }
  const transport: VoiceTransport = {
    ready: true,
    control: message => {
      controls.push(message)
    },
    pcm: frame => {
      frames.push(frame)
    },
  }
  const voice = new NativeVoice(
    bridge,
    transport,
    () => {},
    message => errors.push(message),
  )
  const signed = new Uint8Array([0x00, 0x80, 0xff, 0x7f])
  voice.frame(signed, "glasses")
  expect(frames).toHaveLength(0)
  await voice.start("request1")
  voice.frame(signed, "phone")
  voice.frame(signed, "glasses")
  await voice.stop(false)
  voice.frame(signed, "glasses")
  expect(microphone).toEqual([true, false])
  expect(frames).toEqual([signed])
  expect(controls).toEqual([{
    type: "voice.start",
    requestId: "request1",
    sampleRate: 16000,
    channels: 1,
    format: "s16le",
  }, { type: "voice.end", requestId: "request1" }])
  expect(errors).toEqual([])
})

test("release/suspend while SDK mic-open is unresolved still closes it and cancels the utterance", async () => {
  const opened = Promise.withResolvers<void>()
  const opening = Promise.withResolvers<boolean>()
  const microphone: boolean[] = []
  const controls: unknown[] = []
  const frames: Uint8Array[] = []
  const bridge: VoiceBridge = {
    async audioControl(open) {
      microphone.push(open)
      if (open) {
        opened.resolve()
        return opening.promise
      }
      return true
    },
  }
  const transport: VoiceTransport = {
    ready: true,
    control: message => {
      controls.push(message)
    },
    pcm: frame => {
      frames.push(frame)
    },
  }
  const voice = new NativeVoice(bridge, transport, () => {}, () => {})
  const starting = voice.start("request1")
  await opened.promise
  voice.setEnabled(false)
  const stopping = voice.stop(true)
  voice.frame(new Uint8Array([1, 0]), "glasses")
  opening.resolve(true)
  await Promise.all([starting, stopping])
  expect(microphone).toEqual([true, false])
  expect(frames).toEqual([])
  expect(controls).toEqual([{
    type: "voice.start",
    requestId: "request1",
    sampleRate: 16000,
    channels: 1,
    format: "s16le",
  }, { type: "voice.cancel", requestId: "request1" }])
  await expect(voice.start("request2")).rejects.toThrow("inactive")
})

test("next utterance cannot start before prior microphone-close and voice.end settle", async () => {
  const closing = Promise.withResolvers<boolean>()
  const closeStarted = Promise.withResolvers<void>()
  const controls: string[] = []
  const bridge: VoiceBridge = {
    async audioControl(open) {
      if (!open) {
        closeStarted.resolve()
        return closing.promise
      }
      return true
    },
  }
  const transport: VoiceTransport = {
    ready: true,
    control: message => {
      controls.push(`${message.type}:${message.requestId}`)
    },
    pcm: () => {},
  }
  const voice = new NativeVoice(bridge, transport, () => {}, () => {})
  await voice.start("first")
  voice.frame(new Uint8Array([1, 0]), "glasses")
  const stopping = voice.stop(false)
  await closeStarted.promise
  const next = voice.start("second", AudioInputSource.Phone)
  expect(controls).toEqual(["voice.start:first"])
  closing.resolve(true)
  await Promise.all([stopping, next])
  expect(controls).toEqual([
    "voice.start:first",
    "voice.end:first",
    "voice.start:second",
  ])
  await voice.stop(true)
})

test("simulator false-close accepts drained audio but rejects a live microphone", async () => {
  const controls: string[] = []
  const errors: string[] = []
  const transport: VoiceTransport = {
    ready: true,
    control: message => controls.push(`${message.type}:${message.requestId}`),
    pcm: () => {},
  }
  const closeStarted = Promise.withResolvers<void>()
  const closeResult = Promise.withResolvers<boolean>()
  const bridge: VoiceBridge = {
    async audioControl(open, source) {
      if (!open) {
        expect(source).toBe(AudioInputSource.Glasses)
        closeStarted.resolve()
        return closeResult.promise
      }
      return true
    },
  }
  const originalTimeout = window.setTimeout
  const pending: Array<{ handler: () => void; delay?: number }> = []
  const nextWindow = async () => {
    for (let i = 0; i < 100; i++) {
      const index = pending.findIndex(item => item.delay === 200)
      if (index >= 0) {
        return pending.splice(index, 1)[0]!.handler
      }
      await Promise.resolve()
    }
    throw new Error("Microphone never entered its silence window")
  }
  Object.defineProperty(window, "setTimeout", {
    configurable: true,
    value(handler: () => void, delay?: number) {
      pending.push({ handler, delay })
      return 0
    },
  })
  try {
    const voice = new NativeVoice(
      bridge,
      transport,
      () => {},
      message => errors.push(message),
    )
    await voice.start("simulator")
    voice.frame(new Uint8Array([1, 0]), AudioInputSource.Glasses)
    const stopping = voice.stop(false)
    await closeStarted.promise
    closeResult.resolve(false)
    let finishWindow = await nextWindow()
    voice.frame(new Uint8Array([1, 0]), AudioInputSource.Glasses)
    finishWindow()
    finishWindow = await nextWindow()
    finishWindow()
    await stopping
    expect(controls).toEqual(["voice.start:simulator", "voice.end:simulator"])
    expect(errors).toEqual([])

    const nextCloseStarted = Promise.withResolvers<void>()
    const nextCloseResult = Promise.withResolvers<boolean>()
    const continuing = new NativeVoice(
      {
        async audioControl(open) {
          if (!open) {
            nextCloseStarted.resolve()
            return nextCloseResult.promise
          }
          return true
        },
      },
      transport,
      () => {},
      message => errors.push(message),
    )
    await continuing.start("stuck")
    continuing.frame(new Uint8Array([1, 0]), AudioInputSource.Glasses)
    const failed = continuing.stop(false)
    await nextCloseStarted.promise
    nextCloseResult.resolve(false)
    for (let attempt = 0; attempt < 6; attempt++) {
      finishWindow = await nextWindow()
      continuing.frame(new Uint8Array([1, 0]), AudioInputSource.Glasses)
      finishWindow()
    }
    await failed
    expect(errors).toEqual([
      "Microphone remains active after stop was rejected",
    ])
    expect(controls).toContain("voice.cancel:stuck")
    expect(controls).not.toContain("voice.end:stuck")
  } finally {
    Object.defineProperty(window, "setTimeout", {
      configurable: true,
      value: originalTimeout,
    })
  }
})

test("no authenticated state means no microphone start, no PCM, no provider control", async () => {
  let calls = 0
  const voice = new NativeVoice(
    {
      async audioControl() {
        calls++
        return true
      },
    },
    {
      ready: false,
      control: () => {
        calls++
      },
      pcm: () => {
        calls++
      },
    },
    () => {},
    () => {},
  )
  await expect(voice.start("not-authenticated")).rejects.toThrow(
    "Pair and connect",
  )
  voice.frame(new Uint8Array([1, 0]), "glasses")
  expect(calls).toBe(0)
})

test("same-turn release cancels microphone startup instead of opening after release", async () => {
  const microphone: boolean[] = []
  const controls: string[] = []
  const voice = new NativeVoice({
    async audioControl(open) {
      microphone.push(open)
      return true
    },
  }, {
    ready: true,
    control: message => controls.push(message.type),
    pcm: () => { throw new Error("Canceled startup cannot send audio") },
  }, () => {}, () => {})
  const starting = voice.start("quick-release")
  const stopping = voice.stop(false)
  await Promise.all([starting, stopping])
  expect(voice.recording).toBe(false)
  expect(microphone).toEqual([false])
  expect(controls).toEqual(["voice.start", "voice.cancel"])
})
