import {
  type AdapterError,
  type Instrument,
  Money,
  type Quote,
} from "@heads-up/contracts"
import {
  DiscoveryData,
  DiscoveryRequest,
  HistoryData,
  HistoryRequest,
  type MarketDataService,
} from "@heads-up/contracts"
import * as Effect from "effect/Effect"
import {
  decimal,
  decode,
  failure,
  nonempty,
  only,
  rows,
  text,
  timestamp,
} from "./codec"
import { Decimal } from "./decimal"
import { createMetadata, normalizeInstrument, normalizeQuote } from "./metadata"
import {
  checked,
  createClient,
  type OkxConfig,
  type OkxDependencies,
} from "./transport"

/** USD conversion is a fresh, exact public index valuation, never stablecoin parity. */
export function createUsdConversion(
  config: OkxConfig,
  dependencies: OkxDependencies = {},
): (money: Money) => Effect.Effect<Money, AdapterError> {
  const client = createClient(config, dependencies)
  return input =>
    Effect.gen(function*() {
      const money = yield* checked(() => decode(Money, input))
      if (money.currency === "USD") return money
      yield* checked(() => {
        if (!/^[A-Z0-9]{2,12}$/.test(money.currency)) {
          throw failure("UNSUPPORTED", "Unsupported USD index currency")
        }
      })
      const id = `${money.currency}-USD`
      const data = yield* client.get("/api/v5/market/index-tickers", [[
        "instId",
        id,
      ]])
      return yield* checked(() => {
        const row = only(rows(data))
        if (text(row, "instId") !== id) {
          throw failure("NO_DATA", "OKX USD index identity mismatch")
        }
        const at = timestamp(text(row, "ts"))
        if (
          at > client.now() || client.now() - at > 15_000
        ) {
          throw failure("STALE", "OKX USD conversion index is not fresh")
        }
        return decode(Money, {
          amount: new Decimal(money.amount)
            .mul(decimal(text(row, "idxPx"), true))
            .toFixed(),
          currency: "USD",
        })
      })
    })
}

/** Public read-only research coverage; option greeks/activity beyond tickers remain unavailable. */
const capabilities: MarketDataService["capabilities"] = {
  venue: "okx",
  history: true,
  discovery: true,
  optionChains: true,
  coverage:
    "OKX public SPOT/OPTION tickers and candle history for listed instruments; 24h volume/change/open interest; no option greeks or broker scanner",
}

/** This object has no account mutation authority; all endpoints are public read-only endpoints. */
export function createMarketData(
  config: OkxConfig,
  dependencies: OkxDependencies = {},
): MarketDataService {
  const client = createClient(config, dependencies)
  const metadata = createMetadata(client)
  return {
    capabilities,
    history: input =>
      Effect.gen(function*() {
        const request = yield* checked(() => decode(HistoryRequest, input))
        const instrument = yield* metadata.qualify(request.instrument)
        const receivedAt = client.now()
        const rangeDays =
          { "1d": 1, "1w": 7, "1m": 30, "3m": 90, "1y": 365 }[request.range]
        const intervalMs = {
          "1m": 60_000,
          "5m": 300_000,
          "1h": 3_600_000,
          "1d": 86_400_000,
        }[request.interval]
        const bar = { "1m": "1m", "5m": "5m", "1h": "1H", "1d": "1Dutc" }[
          request.interval
        ]
        const start = receivedAt - rangeDays * 86_400_000
        const bars: Array<HistoryData["bars"][number]> = []
        const seen = new Set<number>()
        let cursor: string | null = null
        let exhausted = false
        let incomplete = false
        // Four pages is a hard provider-call bound. Larger requests remain explicitly partial, never re-sampled silently.
        for (let page = 0; page < 4; page++) {
          const query: Array<[string, string]> = [
            [
              "instId",
              instrument.id,
            ],
            ["bar", bar],
            ["limit", "100"],
          ]
          if (cursor !== null) query.push(["after", cursor])
          const data = yield* client.request(
            "GET",
            request.range === "1d"
              ? "/api/v5/market/candles"
              : "/api/v5/market/history-candles",
            query,
            undefined,
            false,
            true,
          )
          const oldest = yield* checked(() => {
            if (data.length > 100) {
              throw failure(
                "NO_DATA",
                "OKX candle response exceeds the requested bound",
              )
            }
            let previous = Infinity
            let oldest: number | null = null
            for (const value of data) {
              if (!Array.isArray(value) || value.length !== 9) {
                throw failure("NO_DATA", "Invalid OKX candle tuple")
              }
              const at = timestamp(value[0])
              if (
                at >= previous || seen.has(at) || at > receivedAt
              ) {
                throw failure(
                  "NO_DATA",
                  "OKX candles are duplicated, unordered or future-dated",
                )
              }
              if (cursor !== null && at >= Number(cursor)) {
                throw failure(
                  "NO_DATA",
                  "OKX candle pagination did not advance",
                )
              }
              seen.add(at)
              previous = at
              oldest = at
              if (value[8] !== "0" && value[8] !== "1") {
                throw failure(
                  "NO_DATA",
                  "Invalid OKX candle confirmation flag",
                )
              }
              // Validate all provider price/volume fields, including the explicitly different base/quote volume columns.
              for (let index = 1; index <= 7; index++) {
                const number = decimal(value[index])
                if (new Decimal(number).isNegative()) {
                  throw failure(
                    "NO_DATA",
                    "Negative OKX candle value",
                  )
                }
              }
              if (value[8] === "0") {
                incomplete = true
                continue
              }
              if (at < start) continue
              bars.push({
                at,
                open: decimal(value[1]),
                high: decimal(value[2]),
                low: decimal(value[3]),
                close: decimal(value[4]),
                volume: decimal(value[5]),
              })
            }
            return oldest
          })
          if (oldest === null || oldest <= start || data.length < 100) {
            exhausted = true
            break
          }
          cursor = String(oldest)
          if (bars.length >= 240) break
        }
        return yield* checked(() => {
          bars.sort((a, b) => a.at - b.at)
          const selected = bars.slice(-240)
          if (!selected.length) {
            throw failure(
              "NO_DATA",
              "OKX returned no confirmed history for this exact instrument and period",
            )
          }
          const first = selected[0]!
          const last = selected.at(-1)!
          const gaps = selected.some((value, index) =>
            index > 0 && value.at - selected[index - 1]!.at > intervalMs
          )
          return decode(HistoryData, {
            instrument,
            currency: instrument.priceCurrency,
            range: request.range,
            interval: request.interval,
            timezone: "UTC",
            session: "24/7",
            volumeUnit: instrument.kind === "option"
              ? "contract"
              : instrument.contractValueCurrency,
            adjustment: "none",
            mode: "live",
            sourceAt: last.at,
            receivedAt,
            partial: incomplete
              || gaps
              || !exhausted
              || bars.length > 240
              || first.at > start + intervalMs,
            bars: selected,
          })
        })
      }),
    discover: input =>
      Effect.gen(function*() {
        const request = yield* checked(() => decode(DiscoveryRequest, input))
        yield* checked(() => {
          if (request.venue !== "okx" || request.kind === "stock") {
            throw failure(
              "UNSUPPORTED",
              "OKX discovery supports SPOT and OPTION only",
            )
          }
          if (request.window !== "24h") {
            throw failure(
              "UNSUPPORTED",
              "OKX discovery supports the rolling 24h window, not a stock session",
            )
          }
          if (
            request.metric === "open_interest" && request.kind !== "option"
          ) throw failure("UNSUPPORTED", "Open interest is not a SPOT metric")
          if (
            request.kind === "option"
            && !request.underlying
            && request.scope === "all"
          ) {
            throw failure(
              "UNSUPPORTED",
              "Option discovery needs an exact underlying family",
            )
          }
          if (
            request.kind === "spot"
            && !/^(?:all|[A-Z0-9]{2,12}|quote:[A-Z0-9]{2,12})$/.test(
              request.scope,
            )
          ) {
            throw failure(
              "UNSUPPORTED",
              "SPOT scope must be all or an exact quote currency",
            )
          }
          if (
            request.kind === "spot" && request.metric === "volume" && request
                .scope === "all"
          ) {
            throw failure(
              "UNSUPPORTED",
              "Volume ranking requires a shared quote currency; select a quote scope",
            )
          }
        })
        const family = request.kind === "option"
          ? request.underlying ?? request.scope
          : undefined
        yield* checked(() => {
          if (family && !/^[A-Z0-9]+-[A-Z0-9]+$/.test(family)) {
            throw failure(
              "UNSUPPORTED",
              "An exact OKX option family is required",
            )
          }
        })
        const listed = yield* metadata.list(request.kind, false, family)
        const quoteScope = request.scope.replace(/^quote:/, "")
        const instruments = yield* checked(() => {
          const result = new Map<string, Instrument>()
          for (const row of listed) {
            if (text(row, "state") !== "live") continue
            const instrument = normalizeInstrument(row)
            if (
              request.kind === "spot" && request.scope !== "all" && instrument
                  .priceCurrency !== quoteScope
            ) continue
            if (
              request.expiry && instrument.option?.expiry !== request.expiry
            ) continue
            result.set(instrument.id, instrument)
          }
          return result
        })
        const query: Array<[string, string]> = [[
          "instType",
          request.kind === "spot" ? "SPOT" : "OPTION",
        ]]
        if (family) query.push(["instFamily", family])
        const data = yield* client.get("/api/v5/market/tickers", query)
        const openInterests = new Map<string, string>()
        if (request.kind === "option") {
          const openData = yield* client.get(
            "/api/v5/public/open-interest",
            query,
          )
          yield* checked(() => {
            for (const row of rows(openData)) {
              const id = nonempty(row, "instId")
              const oi = decimal(text(row, "oi"))
              if (new Decimal(oi).isNegative()) {
                throw failure("NO_DATA", "Negative OKX open interest")
              }
              const at = timestamp(text(row, "ts"))
              if (
                at > client.now()
              ) {
                throw failure("NO_DATA", "Future-dated OKX open interest")
              }
              if (client.now() - at > 15_000) {
                throw failure("STALE", "OKX open interest is stale")
              }
              openInterests
                .set(id, oi)
            }
          })
        }
        return yield* checked(() => {
          if (data.length > 10_000) {
            throw failure(
              "NO_DATA",
              "OKX ticker universe exceeds the supported bound",
            )
          }
          const now = client.now()
          const items: Array<DiscoveryData["items"][number]> = []
          const ids = new Set<string>()
          let stale = 0
          for (const row of rows(data)) {
            const id = nonempty(row, "instId")
            const instrument = instruments.get(id)
            if (!instrument) continue
            if (ids.has(id)) throw failure("NO_DATA", "Duplicate OKX ticker")
            ids.add(id)
            // One illiquid listing without a price or a recent tick must not void the whole scan; it is left out of the ranking.
            let quote: Quote
            try {
              quote = normalizeQuote(row, instrument, now)
            } catch {
              continue
            }
            if (quote.sourceAt === null || now - quote.sourceAt > 15_000) {
              stale++
              continue
            }
            const volumeText = text(row, "vol24h")
            const volume = volumeText === "" ? null : decimal(volumeText)
            const openInterest = openInterests.get(id) ?? null
            let value: string | null = null
            let unit: string
            if (request.metric === "volume") {
              const raw = request.kind === "spot"
                ? text(row, "volCcy24h")
                : volumeText
              value = raw === "" ? null : decimal(raw)
              unit = request.kind === "spot"
                ? instrument.priceCurrency
                : "contract"
            } else if (request.metric === "open_interest") {
              value = openInterest
              unit = "contract"
            } else {
              const open = text(row, "open24h")
              if (
                open !== ""
                && quote.last !== null
                && new Decimal(decimal(open)).gt(0)
              ) {
                value = new Decimal(quote.last)
                  .minus(open)
                  .div(open)
                  .mul(100)
                  .toDecimalPlaces(16)
                  .toFixed()
              }
              unit = "percent"
            }
            if (value === null) continue
            if (
              volume !== null && new Decimal(volume).isNegative()
            ) throw failure("NO_DATA", "Negative OKX volume")
            const reason = request.metric === "volume"
              ? `24h volume ${value} ${unit}${
                request.kind === "spot"
                  ? ` in ${instrument.priceCurrency}`
                  : ""
              }`
              : request.metric === "open_interest"
              ? `24h open interest ${value} contracts`
              : `24h change ${value}%`
            items.push({
              instrument,
              value,
              unit,
              reason,
              quote,
              volume,
              openInterest,
              greeks: null,
            })
          }
          if (items.length === 0) {
            throw stale > 0
              ? failure("STALE", "OKX discovery tickers are stale")
              : failure(
                "NO_DATA",
                "OKX has no actual data for the requested discovery scope and metric",
              )
          }
          items.sort((a, b) =>
            new Decimal(b.value).cmp(a.value)
            || a.instrument.id.localeCompare(b.instrument.id)
          )
          const selected = items.slice(0, request.limit)
          const sourceAt = Math.min(
            ...selected.map(item => item.quote!.sourceAt!),
          )
          return decode(DiscoveryData, {
            venue: "okx",
            kind: request.kind,
            metric: request.metric,
            window: request.window,
            universe: `OKX public ${
              request.kind === "spot"
                ? `SPOT quote=${request.scope}`
                : `OPTION family=${family} expiry=${request.expiry ?? "all"}`
            } live listings; provider 24h tickers; volume=${
              request.kind === "spot"
                ? "base asset (ranking value in quote currency)"
                : "contracts"
            }`,
            mode: "live",
            sourceAt,
            receivedAt: now,
            items: selected,
          })
        })
      }),
  }
}
