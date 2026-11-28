import { expect, test } from "bun:test"
import { marketOpen } from "./hours"

test("qualified early-close and closed dates, not weekdays, determine market state", () => {
  const details = {
    contract: {},
    timeZoneId: "America/New_York",
    liquidHours: "20261127:0930-20261127:1300;20261128:CLOSED",
  }
  expect(marketOpen(details, Date.UTC(2026, 10, 27, 17, 59))).toBe(true)
  expect(marketOpen(details, Date.UTC(2026, 10, 27, 18, 0))).toBe(false)
  expect(marketOpen(details, Date.UTC(2026, 10, 28, 16, 0))).toBe(false)
  expect(marketOpen(details, Date.UTC(2026, 10, 30, 16, 0))).toBeNull()
})

test("missing or unsupported market-hour metadata stays unknown", () => {
  expect(marketOpen({ contract: {} }, Date.now())).toBeNull()
  expect(
    marketOpen({
      contract: {},
      timeZoneId: "not-a-timezone",
      liquidHours: "20261127:0930-1300",
    }, Date.UTC(2026, 10, 27)),
  )
    .toBeNull()
})

test("regular trading hours, not liquid pre/post sessions, gate market orders", () => {
  const at = Date.UTC(2026, 10, 27, 14, 0) // 09:00 New York: inside liquid 04:00-20:00, before the 09:30 regular open
  const regular = {
    contract: {},
    timeZoneId: "America/New_York",
    tradingHours: "20261127:0930-1600",
    liquidHours: "20261127:0400-2000",
  }
  expect(marketOpen(regular, at)).toBe(false)
  expect(marketOpen(regular, Date.UTC(2026, 10, 27, 15, 0))).toBe(true)
  // Without advertised regular hours only the liquid schedule is known and labeled as such.
  expect(
    marketOpen({
      contract: {},
      timeZoneId: "America/New_York",
      liquidHours: "20261127:0400-2000",
    }, at),
  )
    .toBe(true)
})
