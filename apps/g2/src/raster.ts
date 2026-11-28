export const GRAPH_WIDTH = 288
export const GRAPH_HEIGHT = 144
export interface Raster {
  readonly width: number
  readonly height: number
  readonly bytes: Uint8Array
}
export interface PriceBar {
  readonly at: number
  readonly high: string
  readonly low: string
  readonly close: string
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** A dependency-free PNG encoder; white pixels become bright green on G2. */
export function encodePng(
  width: number,
  height: number,
  pixels: Uint8Array,
): Uint8Array {
  if (pixels.length !== width * height) throw new Error("Invalid raster length")
  const scan = new Uint8Array((width + 1) * height)
  for (let y = 0; y < height; y++) {
    scan.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
  }
  const blocks = Math.ceil(scan.length / 65535)
  const zlib = new Uint8Array(2 + scan.length + blocks * 5 + 4)
  zlib.set([0x78, 0x01])
  let position = 2
  for (let offset = 0; offset < scan.length; offset += 65535) {
    const length = Math.min(65535, scan.length - offset)
    zlib[position++] = offset + length === scan.length ? 1 : 0
    zlib[position++] = length & 255
    zlib[position++] = length >>> 8
    zlib[position++] = (~length) & 255
    zlib[position++] = ((~length) >>> 8) & 255
    zlib.set(scan.subarray(offset, offset + length), position)
    position += length
  }
  let a = 1, b = 0
  for (const byte of scan) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  new DataView(zlib.buffer).setUint32(position, ((b << 16) | a) >>> 0)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8 // grayscale, 8-bit; native pipeline quantizes to its 4-bit display
  const chunks: Uint8Array[] = []
  for (
    const [name, data] of [["IHDR", header], ["IDAT", zlib], [
      "IEND",
      new Uint8Array(),
    ]] as const
  ) {
    const chunk = new Uint8Array(data.length + 12)
    new DataView(chunk.buffer).setUint32(0, data.length)
    chunk.set(new TextEncoder().encode(name), 4)
    chunk.set(data, 8)
    new DataView(chunk.buffer).setUint32(
      data.length + 8,
      crc32(chunk.subarray(4, data.length + 8)),
    )
    chunks.push(chunk)
  }
  const output = new Uint8Array(
    8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0),
  )
  output.set([137, 80, 78, 71, 13, 10, 26, 10])
  let offset = 8
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

/** Time-scaled OHLC envelope retains every high/low, including shared-pixel extrema.
 * No close-line is drawn across a declared gap or a missing interval. */
export function chartRaster(
  bars: readonly PriceBar[],
  intervalMs: number,
  gaps: readonly number[] = [],
  width = GRAPH_WIDTH,
  height = GRAPH_HEIGHT,
): Raster {
  if (
    width < 20 || width > GRAPH_WIDTH || height < 20 || height > GRAPH_HEIGHT
  ) throw new Error("Graph exceeds G2 image budget")
  if (!bars.length) throw new Error("No historical bars available")
  let precision = 0
  for (const bar of bars) {
    for (const value of [bar.high, bar.low, bar.close]) {
      if (
        !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || value.length > 120
      ) throw new Error("Invalid historical graph data")
      precision = Math.max(
        precision,
        value.includes(".")
          ? value.length - value.indexOf(".") - 1
          : 0,
      )
    }
  }
  const scaled = (value: string) => {
    const [integer, fraction = ""] = value.split(".")
    return BigInt(integer! + fraction)
      * 10n ** BigInt(precision - fraction.length)
  }
  const normalized = bars.map(bar => ({
    at: bar.at,
    high: scaled(bar.high),
    low: scaled(bar.low),
    close: scaled(bar.close),
  }))
  let minimum = normalized[0]!.low,
    maximum = normalized[0]!.high,
    previousAt = -Infinity
  for (const bar of normalized) {
    if (
      !Number.isSafeInteger(bar.at) || bar.at < 0 || bar
          .low > bar.close || bar
          .high < bar.close || bar
          .low > bar.high || bar
          .at <= previousAt
    ) throw new Error("Invalid historical graph data")
    if (bar.low < minimum) minimum = bar.low
    if (bar.high > maximum) maximum = bar.high
    previousAt = bar.at
  }
  const pixels = new Uint8Array(width * height)
  const firstAt = bars[0]!.at, lastAt = bars.at(-1)!.at
  const span = maximum - minimum || 1n
  const y = (value: bigint) =>
    maximum === minimum
      ? Math.floor(height / 2)
      : 3 + Number(((maximum - value) * BigInt(height - 7) + span / 2n) / span)
  const x = (at: number) =>
    lastAt === firstAt
      ? Math.floor(width / 2)
      : Math.round(3 + (at - firstAt) / (lastAt - firstAt) * (width - 7))
  const point = (px: number, py: number) => {
    if (px >= 0 && px < width && py >= 0 && py < height) {
      pixels[py * width + px] = 255
    }
  }
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0)
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1
    let error = dx + dy
    for (;;) {
      point(x0, y0)
      if (x0 === x1 && y0 === y1) break
      const twice = 2 * error
      if (twice >= dy) {
        error += dy
        x0 += sx
      }
      if (twice <= dx) {
        error += dx
        y0 += sy
      }
    }
  }
  for (let index = 0; index < normalized.length; index++) {
    const bar = normalized[index]!, previous = normalized[index - 1]
    line(x(bar.at), y(bar.low), x(bar.at), y(bar.high))
    point(x(bar.at), y(bar.close))
    const gap = previous
      && (bar.at - previous.at > intervalMs * 1.5
        || gaps.some(at => at > previous.at && at <= bar.at))
    if (previous && !gap) {
      line(
        x(previous.at),
        y(previous.close),
        x(bar.at),
        y(bar.close),
      )
    }
  }
  return { width, height, bytes: encodePng(width, height, pixels) }
}

/** Rasterize the supplied SVG itself: the eye/iris/candlesticks are never redrawn. */
export async function apertureRaster(apertureSvg: string): Promise<Raster> {
  const width = 120, height = 72
  const image = new Image()
  const url = URL.createObjectURL(
    new Blob([apertureSvg], { type: "image/svg+xml" }),
  )
  try {
    // The host WebView need not implement ES2024 Promise.withResolvers.
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () =>
        reject(new Error("Aperture asset could not be decoded"))
      image.src = url
    })
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) throw new Error("Aperture rasterization unavailable")
    context.drawImage(image, 0, 0, width, height)
    const rgba = context.getImageData(0, 0, width, height).data
    const pixels = new Uint8Array(width * height)
    for (let index = 0; index < pixels.length; index++) {
      pixels[index] = rgba[index * 4 + 3]! >= 128 ? 255 : 0
    }
    return { width, height, bytes: encodePng(width, height, pixels) }
  } finally {
    URL.revokeObjectURL(url)
  }
}
