import { expect, test } from "bun:test"
import { inflateSync } from "node:zlib"
import { chartRaster, GRAPH_HEIGHT, GRAPH_WIDTH } from "./raster"

function pixels(png: Uint8Array): Uint8Array {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  expect(view.getUint32(16)).toBe(GRAPH_WIDTH)
  expect(view.getUint32(20)).toBe(GRAPH_HEIGHT)
  let offset = 8
  while (offset < png.length) {
    const length = view.getUint32(offset)
    const type = new TextDecoder().decode(png.subarray(offset + 4, offset + 8))
    if (type === "IDAT") {
      return new Uint8Array(
        inflateSync(png.subarray(offset + 8, offset + 8 + length)),
      )
    }
    offset += length + 12
  }
  throw new Error("Graph did not contain encoded image bytes")
}

test("real deterministic monochrome PNG retains per-bar extrema and leaves missing sessions blank", () => {
  const bars = [
    { at: 0, high: "20", low: "5", close: "10" },
    { at: 60_000, high: "100", low: "1", close: "12" },
    { at: 600_000, high: "22", low: "8", close: "18" },
  ]
  const raster = chartRaster(bars, 60_000)
  expect(raster.width).toBeLessThanOrEqual(288)
  expect(raster.height).toBeLessThanOrEqual(144)
  expect(raster.bytes).toEqual(chartRaster(bars, 60_000).bytes)
  const data = pixels(raster.bytes)
  const stride = GRAPH_WIDTH + 1
  const peakX = Math.round(3 + 0.1 * (GRAPH_WIDTH - 7))
  expect(data[3 * stride + 1 + peakX]).toBe(255)
  expect(data[(GRAPH_HEIGHT - 4) * stride + 1 + peakX]).toBe(255)
  for (let y = 0; y < GRAPH_HEIGHT; y++) {
    expect(data[y * stride]).toBe(0) // real PNG scanline filter, not raw/fake image data
    expect(data[y * stride + 1 + 144]).toBe(0) // no invented interpolation across nine absent bars
  }
})

test("explicit gaps prevent connections even when timestamps are adjacent", () => {
  const bars = [{ at: 0, high: "1", low: "1", close: "1" }, {
    at: 60_000,
    high: "2",
    low: "2",
    close: "2",
  }]
  const data = pixels(chartRaster(bars, 60_000, [60_000]).bytes)
  for (let y = 0; y < GRAPH_HEIGHT; y++) {
    expect(data[y * (GRAPH_WIDTH + 1) + 1 + 144])
      .toBe(0)
  }
})

test("no empty, reordered, non-finite or invalid historical data becomes a chart", () => {
  expect(() => chartRaster([], 60_000)).toThrow("No historical")
  expect(() =>
    chartRaster([{ at: 1, high: "NaN", low: "0", close: "0" }], 60_000)
  )
    .toThrow("Invalid")
  expect(() =>
    chartRaster([{ at: 1, high: "1", low: "2", close: "1" }], 60_000)
  )
    .toThrow("Invalid")
  expect(() =>
    chartRaster([{ at: 1, high: "1", low: "0", close: "1" }, {
      at: 1,
      high: "1",
      low: "0",
      close: "1",
    }], 60_000)
  )
    .toThrow("Invalid")
  expect(() =>
    chartRaster([{ at: 1, high: "1", low: "0", close: "1" }], 60_000, [], 289)
  )
    .toThrow("budget")
})

test("financial decimal extrema survive differences smaller than a JavaScript float", () => {
  const data = pixels(
    chartRaster([{
      at: 1,
      high: "0.1000000000000000001",
      low: "0.1000000000000000000",
      close: "0.1000000000000000001",
    }], 60_000)
      .bytes,
  )
  const stride = GRAPH_WIDTH + 1
  expect(data[3 * stride + 1 + GRAPH_WIDTH / 2]).toBe(255)
  expect(data[(GRAPH_HEIGHT - 4) * stride + 1 + GRAPH_WIDTH / 2]).toBe(255)
})
