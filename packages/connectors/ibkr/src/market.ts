// Vendor pacing sleeps, owned timers and promise joins stay in this boundary.
/** @effect-diagnostics asyncFunction:skip-file */
/** @effect-diagnostics globalTimers:skip-file */
/** @effect-diagnostics newPromise:skip-file */
import type { DataMode, Instrument, Position } from "@heads-up/contracts"
import {
  DiscoveryData,
  DiscoveryRequest,
  HistoryData,
  HistoryRequest,
  type MarketDataService,
} from "@heads-up/contracts"
import {
  BarSizeSetting,
  type ContractDetails,
  Instrument as ScannerInstrument,
  OptionType,
  ScanCode,
  type ScannerSubscription,
  SecType,
  WhatToShow,
} from "@stoqey/ib"
import * as Schema from "effect/Schema"
import { boundary } from "./broker"
import { dec, decimal, fail, number } from "./decimal"
import { type Session, sessionFor } from "./session"
import type { IbkrConfig, IbkrDependencies } from "./types"

const barsizes = {
  "1m": BarSizeSetting.MINUTES_ONE,
  "5m": BarSizeSetting.MINUTES_FIVE,
  "1h": BarSizeSetting.HOURS_ONE,
  "1d": BarSizeSetting.DAYS_ONE,
}
const durations = {
  "1d": "1 D",
  "1w": "1 W",
  "1m": "1 M",
  "3m": "3 M",
  "1y": "1 Y",
}
const seconds = { "1m": 60, "5m": 300, "1h": 3600, "1d": 86400 }
const days = { "1d": 1, "1w": 7, "1m": 31, "3m": 93, "1y": 366 }
function dayStamp(value: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  if (!match) throw fail("NO_DATA", "Invalid broker session date")
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}
// These private promise adapters own broker callback requests; exported research APIs return Effects.
async function history(
  session: Session,
  input: HistoryRequest,
): Promise<HistoryData> {
  const request = Schema.decodeUnknownSync(HistoryRequest)(input, {
    onExcessProperty: "error",
  })
  if (days[request.range] * 86400 / seconds[request.interval] > 12_000) {
    throw fail(
      "UNSUPPORTED",
      "Requested range/interval exceeds bounded IBKR history coverage; choose a coarser interval",
    )
  }
  const q = await session.resolve(request.instrument),
    id = session.id(),
    bars: HistoryData["bars"][number][] = []
  let count = 0
  await session.request<void>(id, (on, resolve) => {
    on(
      "historicalData",
      (
        req: number,
        time: string,
        open: number,
        high: number,
        low: number,
        close: number,
        volume: number,
      ) => {
        if (req !== id) return
        // @stoqey/ib 1.6.15 emits its end marker through historicalData, not historicalDataEnd.
        if (
          time === "finished" || time.startsWith("finished-")
        ) return resolve()
        if (++count > 12_000) {
          throw fail("NO_DATA", "Broker history exceeded bounded request")
        }
        const at = /^\d{8}$/
            .test(time)
          ? dayStamp(time)
          : /^\d{9,11}$/.test(time)
          ? Number(time) * 1000
          : Number.NaN
        if (!Number.isSafeInteger(at) || at > session.now()) {
          throw fail("NO_DATA", "Invalid historical bar timestamp")
        }
        const bar = {
          at,
          open: decimal(open),
          high: decimal(high),
          low: decimal(low),
          close: decimal(close),
          volume: volume < 0 ? null : decimal(volume),
        }
        if (
          [open, high, low, close]
            .some(v => v < 0) || high < Math
              .max(open, low, close) || low > Math
              .min(open, high, close)
        ) throw fail("NO_DATA", "Invalid historical OHLC")
        bars.push(bar)
      },
    )
    session.transport.reqHistoricalData(
      id,
      q.contract,
      "",
      durations[request.range],
      barsizes[request.interval],
      WhatToShow.TRADES,
      true,
      2,
      false,
    )
  }, () => session.transport.cancelHistoricalData(id))
  if (!bars.length) {
    throw fail("NO_DATA", "No entitled historical bars returned")
  }
  bars.sort((a, b) => a.at - b.at)
  if (bars.some((b, i) => i > 0 && b.at <= bars[i - 1]!.at)) {
    throw fail("NO_DATA", "Duplicate historical bars")
  }
  const limited = bars.slice(-240)
  return Schema.decodeUnknownSync(HistoryData)({
    instrument: q.instrument,
    currency: q.instrument.priceCurrency,
    range: request.range,
    interval: request.interval,
    timezone: request.interval === "1d"
      ? `${q.details.timeZoneId ?? "exchange"} session date (UTC date label)`
      : "UTC",
    session: `Regular trading hours only; ${
      q.details.liquidHours ?? "schedule unavailable"
    }`,
    volumeUnit: q.instrument.quantityUnit,
    adjustment: "split",
    mode: "unavailable",
    sourceAt: limited.at(-1)!.at,
    receivedAt: session.now(),
    partial: bars.length > 240,
    bars: limited,
  }, { onExcessProperty: "error" })
}
// Contract-chain callbacks and exact qualifications share the owning session's abort signal.
async function optionUniverse(
  session: Session,
  request: DiscoveryRequest,
): Promise<Instrument[]> {
  if (request.scope !== "SMART") {
    throw fail(
      "UNSUPPORTED",
      "Option discovery supports the explicitly labeled SMART sample only",
    )
  }
  if (!request.underlying || !request.expiry) {
    throw fail(
      "UNSUPPORTED",
      "Option discovery requires explicit underlying and expiry",
    )
  }
  const matches = await session.search({
    text: request.underlying,
    kind: "stock",
    limit: 20,
  })
  const exact = matches.filter(i =>
    session.qualified.get(i.id)?.contract.symbol?.toUpperCase()
      === request.underlying!.toUpperCase()
  )
  if (exact.length !== 1) throw fail("NO_DATA", "Ambiguous option underlying")
  const underlying = await session.resolve(exact[0]!), id = session.id()
  type Chain = { tradingClass: string; multiplier: string; strikes: number[] }
  const chains: Chain[] = [], expiry = request.expiry.replaceAll("-", "")
  await session.request<void>(id, (on, resolve) => {
    on(
      "securityDefinitionOptionParameter",
      (
        req: number,
        exchange: string,
        conId: number,
        tradingClass: string,
        multiplier: string,
        expirations: string[],
        strikes: number[],
      ) => {
        if (
          req === id && exchange === "SMART" && conId === underlying
              .contract
              .conId && expirations.includes(expiry)
        ) chains.push({ tradingClass, multiplier, strikes })
      },
    )
    on("securityDefinitionOptionParameterEnd", (req: number) => {
      if (req === id) resolve()
    })
    session.transport.reqSecDefOptParams(
      id,
      underlying.contract.symbol!,
      "",
      "STK",
      underlying.contract.conId!,
    )
  })
  if (chains.length !== 1) {
    throw fail("NO_DATA", "Option trading class is unavailable or ambiguous")
  }
  const chain = chains[0]!, result: Instrument[] = []
  for (
    const strike of [...chain.strikes].sort((a, b) => a - b).slice(
      0,
      Math.ceil(request.limit / 2),
    )
  ) {
    for (const right of [OptionType.Call, OptionType.Put]) {
      if (result.length >= request.limit) break
      result.push(
        (await session.qualify({
          symbol: underlying.contract.symbol!,
          secType: SecType.OPT,
          exchange: "SMART",
          currency: underlying.contract.currency!,
          lastTradeDateOrContractMonth: expiry,
          strike,
          right,
          multiplier: number(chain.multiplier),
          tradingClass: chain.tradingClass,
        }))
          .instrument,
      )
    }
  }
  return result
}
// The scanner and quote samples form one owned vendor transaction, including all teardown.
async function discover(
  session: Session,
  input: DiscoveryRequest,
): Promise<DiscoveryData> {
  const request = Schema.decodeUnknownSync(DiscoveryRequest)(input, {
    onExcessProperty: "error",
  })
  if (
    request.venue !== "ibkr" || request.window !== "session" || request
        .kind === "spot"
  ) {
    throw fail(
      "UNSUPPORTED",
      "IBKR research supports session stock/option coverage, not 24-hour crypto rankings",
    )
  }
  let instruments: Instrument[], universe: string
  const reasons = new Map<string, string>()
  if (request.kind === "option") {
    instruments = await optionUniverse(session, request)
    universe =
      `SMART ${request.underlying} ${request.expiry}; at most ${request.limit} contracts, lowest listed strikes, call then put; ranking only within this bounded sample`
    for (const instrument of instruments) {
      reasons.set(
        instrument.id,
        `SMART ${request.underlying} ${request.expiry} chain sample`,
      )
    }
  } else {
    if (request.metric === "open_interest") {
      throw fail("UNSUPPORTED", "Stock open interest is not a broker metric")
    }
    const scanCode = request.metric === "volume"
      ? ScanCode.MOST_ACTIVE
      : ScanCode.TOP_PERC_GAIN
    if (!/^STK\.[A-Z.]{2,40}$/.test(request.scope)) {
      throw fail(
        "UNSUPPORTED",
        "Provide an exact broker stock scanner location such as STK.US.MAJOR",
      )
    }
    const parameters = await session.request<string>(null, (on, resolve) => {
      on("scannerParameters", (xml: string) => resolve(xml))
      session.transport.reqScannerParameters()
    })
    if (
      parameters.length > 2_000_000
      || !parameters.includes(`<locationCode>${request.scope}</locationCode>`)
      || !parameters.includes(`<scanCode>${ScanCode[scanCode]}</scanCode>`)
    ) {
      throw fail(
        "UNSUPPORTED",
        "Scanner location or metric not advertised by this Gateway",
      )
    }
    const id = session.id(),
      rows: Array<{ rank: number; details: ContractDetails }> = []
    await session.request<void>(id, (on, resolve) => {
      on(
        "scannerData",
        (req: number, rank: number, details: ContractDetails) => {
          if (req === id && rows.length < request.limit) {
            rows.push({ rank, details })
          }
        },
      )
      on("scannerDataEnd", (req: number) => {
        if (req === id) {
          resolve()
        }
      })
      // Location is validated against the broker's advertised scanner parameters, not an arbitrary endpoint.
      const locationCode = request.scope as NonNullable<
        ScannerSubscription["locationCode"]
      >
      session.transport.reqScannerSubscription(
        id,
        {
          numberOfRows: request.limit,
          instrument: ScannerInstrument.STK,
          locationCode,
          scanCode,
        },
        [],
        [],
      )
    }, () => session.transport.cancelScannerSubscription(id))
    instruments = []
    for (const row of rows.sort((a, b) => a.rank - b.rank)) {
      instruments.push((await session.qualify(row.details.contract)).instrument)
      reasons.set(
        String(row.details.contract.conId),
        `IBKR ${
          ScanCode[scanCode]
        } scanner rank ${row.rank} in ${request.scope}`,
      )
    }
    universe = `${request.scope}; IBKR ${
      ScanCode[scanCode]
    }, top ${request.limit}; ranking metrics from entitled quote callbacks`
  }
  const items: DiscoveryData["items"][number][] = []
  const modes: DataMode[] = []
  // Four entitled subscriptions at a time bound Gateway pressure without serial 1.2s sampling per row.
  for (let offset = 0; offset < instruments.length; offset += 4) {
    const batch = instruments.slice(offset, offset + 4)
    // Gateway pacing lives in this vendor promise scope; a bounded plain sleep sits between owned batches.
    if (offset > 0) {
      await new Promise(resolve => {
        setTimeout(resolve, 250)
      })
    }
    // allSettled joins every owned request before a failure can leave the serialized session scope.
    const samples = await Promise.allSettled(
      batch.map(instrument => session.quoteSnapshot(instrument, true)),
    )
    for (const sample of samples) {
      if (sample.status === "rejected") throw sample.reason
    }
    for (let index = 0; index < batch.length; index++) {
      const sample = samples[index]!
      if (sample.status !== "fulfilled") continue
      const instrument = batch[index]!, snapshot = sample.value
      const value = request.metric === "volume"
        ? snapshot.volume
        : request.metric === "open_interest"
        ? snapshot.openInterest
        : snapshot.change
      if (value === null) {
        throw fail(
          "NO_DATA",
          `Requested ${request.metric} metric unavailable for this entitled universe`,
        )
      }
      modes.push(snapshot.quote.mode)
      items.push({
        instrument,
        value,
        unit: request.metric === "change_percent"
          ? "percent"
          : request.metric === "open_interest"
          ? "contract"
          : instrument.quantityUnit,
        reason: reasons.get(instrument.id) ?? universe,
        quote: snapshot.quote,
        volume: snapshot.volume,
        openInterest: snapshot.openInterest,
        greeks: snapshot.greeks as Position["greeks"],
      })
    }
  }
  items.sort((a, b) => dec(b.value).comparedTo(a.value))
  if (!items.length) {
    throw fail("NO_DATA", "Broker scanner returned no eligible instruments")
  }
  const mode: DataMode = modes.includes("unavailable")
    ? "unavailable"
    : modes.includes("frozen")
    ? "frozen"
    : modes.includes("delayed")
    ? "delayed"
    : "live"
  const times = items.map(i => i.quote?.sourceAt).filter((t): t is number =>
    t !== null && t !== undefined
  )
  return Schema.decodeUnknownSync(DiscoveryData)({
    venue: "ibkr",
    kind: request.kind,
    metric: request.metric,
    window: request.window,
    universe,
    mode,
    sourceAt: times.length === items.length ? Math.min(...times) : null,
    receivedAt: session.now(),
    items,
  }, { onExcessProperty: "error" })
}
export function createMarketData(
  config: IbkrConfig,
  deps: IbkrDependencies,
): MarketDataService {
  const session = sessionFor(config, deps)
  const capabilities: MarketDataService["capabilities"] = {
    venue: "ibkr",
    history: true,
    discovery: true,
    optionChains: true,
    coverage:
      "Gateway-entitled reqScannerSubscription locations and reqHistoricalData for qualified contracts; delayed/frozen per market-data mode; option chains via reqSecDefOptParams; option greeks need option and underlying subscriptions",
  }
  return {
    capabilities,
    // Connection and callback work are joined by the interruptible promise boundary.
    history: request =>
      boundary(signal =>
        session.scoped(signal, async () => {
          await session.connect()
          return history(session, request)
        })
      ),
    discover: request =>
      boundary(signal =>
        session.scoped(signal, async () => {
          await session.connect()
          return discover(session, request)
        })
      ),
  }
}
