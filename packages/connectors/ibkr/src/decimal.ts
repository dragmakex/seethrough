import { AdapterError } from "@heads-up/contracts"
import Decimal from "decimal.js"
import * as Schema from "effect/Schema"

export const fail = (
  code: AdapterError["code"],
  message: string,
  outcome: AdapterError["outcome"] = null,
) => new AdapterError({ code, message, outcome })
const MathDecimal = Decimal.clone({ precision: 160 })
export const dec = (value: Decimal.Value) => new MathDecimal(value)
export function decimal(value: string | number): string {
  if (
    typeof value === "number"
    && (!Number.isFinite(value) || Math.abs(value) >= 1e100)
  ) throw fail("NO_DATA", "Broker numeric field unavailable")
  const result = dec(value)
  if (!result.isFinite()) {
    throw fail("NO_DATA", "Broker numeric field unavailable")
  }
  const text = result.toFixed()
  if (text.length > 120) {
    throw fail("UNSUPPORTED", "Decimal exceeds supported precision")
  }
  return text
}
export function number(value: string): number {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || value.length > 120) {
    throw fail("REJECTED", "Invalid decimal", "not_sent")
  }
  const result = Number(value)
  if (!Number.isFinite(result) || !dec(result.toString()).eq(value)) {
    throw fail(
      "UNSUPPORTED",
      "Client numeric conversion would change confirmed decimal",
      "not_sent",
    )
  }
  return result
}
export function positive(value: string): number {
  const result = number(value)
  if (result <= 0) {
    throw fail("REJECTED", "Expected positive quantity or price", "not_sent")
  }
  return result
}
export function nullable(value: number | undefined): string | null {
  if (
    value === undefined || !Number.isFinite(value) || Math
        .abs(value) >= 1e100
  ) return null
  return decimal(value)
}
export function step(value: string, increment: string): void {
  if (!dec(value).mod(increment).isZero()) {
    throw fail("REJECTED", "Value is not an exact broker increment", "not_sent")
  }
}
export function normalizeError(
  error: unknown,
  outcome: AdapterError["outcome"] = null,
): AdapterError {
  return Schema.is(AdapterError)(error)
    ? error
    : fail("TRANSPORT", "IBKR transport or durable storage failed", outcome)
}
export function brokerError(code: number): AdapterError {
  if ([354, 10089, 10090, 10167, 10168, 10186].includes(code)) {
    return fail("PERMISSION", "Required market data entitlement is unavailable")
  }
  if ([162, 420, 100, 101, 429].includes(code)) {
    return fail("RATE_LIMIT", "IBKR pacing or market data limit")
  }
  if ([200, 165, 166, 366].includes(code)) {
    return fail("NO_DATA", "IBKR has no matching data")
  }
  if ([201, 203, 321, 322, 323, 10268, 10269].includes(code)) {
    return fail("REJECTED", "IBKR rejected the request", "not_sent")
  }
  if ([502, 504, 1100, 1300].includes(code)) {
    return fail("TRANSPORT", "Gateway connection unavailable")
  }
  return fail("PERMISSION", "IBKR request is not available for this account")
}
