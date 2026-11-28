import { AdapterError } from "@heads-up/contracts"
import * as Schema from "effect/Schema"
import { Decimal } from "./decimal"

export type Row = Readonly<Record<string, unknown>>
export const failure = (
  code: AdapterError["code"],
  message: string,
  outcome: AdapterError["outcome"] = null,
) => new AdapterError({ code, message, outcome })

export function record(value: unknown): Row {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw failure("NO_DATA", "Invalid OKX object")
  }
  return value as Row
}
export function text(row: Row, key: string): string {
  const value = row[key]
  if (typeof value !== "string") throw failure("NO_DATA", `Invalid OKX ${key}`)
  return value
}
export function nonempty(row: Row, key: string): string {
  const value = text(row, key)
  if (!value || value.length > 256) {
    throw failure("NO_DATA", `Missing OKX ${key}`)
  }
  return value
}
export function decimal(value: unknown, positive = false): string {
  if (
    typeof value !== "string"
    || value.length > 120
    || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
    || (positive && new Decimal(value).lte(0))
  ) throw failure("NO_DATA", "Invalid OKX decimal")
  return value
}
export function nullableDecimal(row: Row, key: string): string | null {
  const value = text(row, key)
  return value === "" ? null : decimal(value)
}
export function timestamp(value: unknown): number {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw failure("NO_DATA", "Invalid OKX timestamp")
  }
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) {
    throw failure("NO_DATA", "Invalid OKX timestamp")
  }
  return number
}
export function rows(value: unknown): ReadonlyArray<Row> {
  if (!Array.isArray(value)) throw failure("NO_DATA", "Invalid OKX data array")
  return value.map(record)
}
export function only(data: ReadonlyArray<Row>): Row {
  if (data.length !== 1 || !data[0]) {
    throw failure("NO_DATA", "Expected one exact OKX result")
  }
  return data[0]
}
export function decode<A>(schema: Schema.Decoder<A>, value: unknown): A {
  try {
    return Schema.decodeUnknownSync(schema)(value, {
      onExcessProperty: "error",
    })
  } catch {
    throw failure("NO_DATA", "OKX result violates the canonical schema")
  }
}
export function providerError(code: string, write: boolean): AdapterError {
  const kind = code === "50011" || code === "50040"
    ? "RATE_LIMIT"
    : [
        "50101",
        "50103",
        "50104",
        "50105",
        "50106",
        "50107",
        "50110",
        "50111",
        "50113",
        "50114",
        "50119",
      ]
        .includes(code)
    ? "AUTH_REQUIRED"
    : ["50120", "51010", "51004", "51155"].includes(code)
    ? "PERMISSION"
    : ["51603", "51400"].includes(code)
    ? "NO_DATA"
    : "REJECTED"
  // Provider messages can contain account/order details; expose only its bounded error code.
  return failure(
    kind,
    `OKX rejected request (${/^\d{1,10}$/.test(code) ? code : "invalid code"})`,
    write ? "not_sent" : null,
  )
}
export const Envelope = Schema.Struct({
  code: Schema.String,
  msg: Schema.String,
  data: Schema.Array(Schema.Unknown),
  inTime: Schema.optional(Schema.String),
  outTime: Schema.optional(Schema.String),
})
