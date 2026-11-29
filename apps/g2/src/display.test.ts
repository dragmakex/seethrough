import {
  type CreateStartUpPageContainer,
  ImageRawDataUpdateResult,
  type RebuildPageContainer,
  StartUpPageCreateResult,
} from "@evenrealities/even_hub_sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  type DisplayBridge,
  type LensFrame,
  NativeDisplay,
  validateFrame,
} from "./display"
import { chartRaster } from "./raster"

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
const frame: LensFrame = {
  key: "session",
  title: "SeeThrough",
  body: "Native SDK session",
  choices: ["Speak", "Positions"],
}

test("native graph creates a placeholder, awaits each real image call, and checks acceptance", async () => {
  const calls: string[] = []
  const containers: (CreateStartUpPageContainer | RebuildPageContainer)[] = []
  const firstImage = Promise.withResolvers<ImageRawDataUpdateResult>()
  const secondImage = Promise.withResolvers<ImageRawDataUpdateResult>()
  const firstStarted = Promise.withResolvers<void>()
  const secondStarted = Promise.withResolvers<void>()
  let sends = 0, inFlight = 0, maximum = 0
  const bridge: DisplayBridge = {
    async createStartUpPageContainer(page) {
      containers.push(page)
      calls.push("startup")
      return StartUpPageCreateResult.success
    },
    async rebuildPageContainer(page) {
      containers.push(page)
      calls.push("placeholder")
      return true
    },
    async textContainerUpgrade() {
      calls.push("text")
      return true
    },
    async updateImageRawData(update) {
      expect(update.imageData).toBeInstanceOf(Uint8Array)
      calls.push("image")
      inFlight++
      maximum = Math.max(maximum, inFlight)
      if (sends === 0) firstStarted.resolve()
      else secondStarted.resolve()
      const result =
        await (sends++ === 0 ? firstImage.promise : secondImage.promise)
      inFlight--
      return result
    },
    async shutDownPageContainer(mode) {
      expect(mode).toBe(1)
      calls.push("system-exit-dialog")
      return true
    },
  }
  const errors: string[] = []
  const display = new NativeDisplay(bridge, error => errors.push(error))
  await display.start(frame)
  const image = chartRaster(
    [{ at: 1, high: "2", low: "1", close: "2" }],
    60_000,
  )
  display.set({ ...frame, key: "chart-1", image })
  await firstStarted.promise
  expect(calls).toEqual(["startup", "placeholder", "image"])
  expect(display.renderedKey).toBeNull()
  display.set({
    ...frame,
    key: "chart-2",
    image: { ...image, bytes: image.bytes.slice() },
  })
  expect(sends).toBe(1)
  firstImage.resolve(ImageRawDataUpdateResult.success)
  await secondStarted.promise
  expect(sends).toBe(2)
  secondImage.resolve(ImageRawDataUpdateResult.success)
  await display.exitDialog()
  expect(maximum).toBe(1)
  expect(display.renderedKey).toBe("chart-2")
  expect(errors).toEqual([])
  for (const page of containers) {
    const nonImages = [...(page.textObject ?? []), ...(page.listObject ?? [])]
    expect(nonImages.filter(container => container.isEventCapture === 1))
      .toHaveLength(1)
    expect(nonImages.length).toBeLessThanOrEqual(8)
    expect(page.textObject?.every(container => container.textColor === 4)).toBe(
      true,
    )
    expect(page.imageObject?.length ?? 0).toBeLessThanOrEqual(4)
    expect(page.containerTotalNum).toBe(
      nonImages.length + (page.imageObject?.length ?? 0),
    )
  }
  expect(calls.at(-1)).toBe("system-exit-dialog")
  display.dispose()
})

test("an SDK image failure is surfaced, never accepted as native graph proof or retried endlessly", async () => {
  let sends = 0
  const bridge: DisplayBridge = {
    async createStartUpPageContainer() {
      return StartUpPageCreateResult.success
    },
    async rebuildPageContainer() {
      return true
    },
    async textContainerUpgrade() {
      return true
    },
    async updateImageRawData() {
      sends++
      return ImageRawDataUpdateResult.sendFailed
    },
    async shutDownPageContainer() {
      return true
    },
  }
  const errors: string[] = []
  const failed = Promise.withResolvers<void>()
  const display = new NativeDisplay(bridge, error => {
    errors.push(error)
    failed.resolve()
  })
  await display.start(frame)
  display.set({
    ...frame,
    key: "failure",
    image: chartRaster([{ at: 1, high: "2", low: "1", close: "1" }], 60_000),
  })
  await failed.promise
  expect(errors).toEqual(["Native image update failed: sendFailed"])
  expect(display.renderedKey).toBeNull()
  display.set({ ...frame, key: "not-a-fake-replacement" })
  expect(sends).toBe(1)
  display.dispose()
})

test("native visible/list/image budgets reject unsafe payloads", () => {
  expect(() => validateFrame({ ...frame, body: "x".repeat(1001) })).toThrow(
    "1,000",
  )
  expect(() => validateFrame({ ...frame, choices: ["x".repeat(65)] })).toThrow(
    "list",
  )
  expect(() => validateFrame({ ...frame, choices: Array(21).fill("entry") }))
    .toThrow("list")
  expect(() =>
    validateFrame({
      ...frame,
      image: { width: 289, height: 144, bytes: new Uint8Array() },
    })
  )
    .toThrow("288x144")
})
