import type { ContractDetails } from "@stoqey/ib"

/** Interpret only an advertised session; missing, stale or unsupported timezone metadata stays unknown. */
export function marketOpen(
  details: ContractDetails,
  at: number,
): boolean | null {
  // Regular trading hours govern market orders; liquid hours additionally span pre/post sessions.
  const schedule = details.tradingHours || details.liquidHours
  if (!details.timeZoneId || !schedule) return null
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: details.timeZoneId,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find(p => p.type === type)?.value ?? ""
    const date = `${value("year")}${value("month")}${value("day")}`,
      stamp = `${date}${value("hour")}${value("minute")}`
    let advertised = false
    for (const session of schedule.split(";")) {
      const startDate = session.slice(0, 8), hours = session.slice(9)
      if (startDate === date) advertised = true
      if (hours === "CLOSED") continue
      for (const interval of hours.split(",")) {
        const match = /^(?:(\d{8}):)?(\d{4})-(?:(\d{8}):)?(\d{4})$/.exec(
          interval,
        )
        if (!match) return null
        const start = `${match[1] ?? startDate}${match[2]}`,
          end = `${match[3] ?? startDate}${match[4]}`
        if (stamp >= start && stamp < end) return true
        if (end.slice(0, 8) === date) advertised = true
      }
    }
    return advertised ? false : null
  } catch {
    return null
  }
}
