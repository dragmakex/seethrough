import {
  type AdapterError,
  Instrument,
  type InstrumentRef,
  type Kind,
  Quote,
} from "@heads-up/contracts"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import {
  decimal,
  decode,
  failure,
  nonempty,
  nullableDecimal,
  record,
  type Row,
  rows,
  text,
  timestamp,
} from "./codec"
import { Decimal } from "./decimal"
import { checked, type Client } from "./transport"

export function normalizeInstrument(row: Row): Instrument {
  const type = nonempty(row, "instType")
  if (type !== "SPOT" && type !== "OPTION") {
    throw failure(
      "UNSUPPORTED",
      "Only SPOT and OPTION instruments are supported",
    )
  }
  const option = type === "OPTION"
  const settlement = option
    ? nonempty(row, "settleCcy")
    : nonempty(row, "quoteCcy")
  const contract = option ? decimal(text(row, "ctVal"), true) : "1"
  // OKX leaves ctMult empty when no separate multiplier applies; ctVal is still the explicit contract value.
  const multiplier = option ? text(row, "ctMult") : ""
  const contractValue = multiplier
    ? new Decimal(contract).mul(decimal(multiplier, true)).toFixed()
    : contract
  const id = nonempty(row, "instId")
  const right = option ? text(row, "optType") : ""
  if (option && right !== "C" && right !== "P") {
    throw failure("NO_DATA", "Invalid OKX option right")
  }
  const quoteCurrency = text(row, "quoteCcy")
  return decode(Instrument, {
    venue: "okx",
    id,
    symbol: id,
    name: id,
    kind: option ? "option" : "spot",
    quantityUnit: option ? "contract" : "base_asset",
    priceCurrency: quoteCurrency || settlement,
    settlementCurrency: settlement,
    tickSize: decimal(text(row, "tickSz"), true),
    lotSize: decimal(text(row, "lotSz"), true),
    minQuantity: decimal(text(row, "minSz"), true),
    contractValue,
    contractValueCurrency: option
      ? nonempty(row, "ctValCcy")
      : nonempty(row, "baseCcy"),
    option: option
      ? {
        underlying: nonempty(row, "uly"),
        expiry: DateTime.formatIsoDate(
          DateTime.makeUnsafe(timestamp(text(row, "expTime"))),
        ),
        strike: decimal(text(row, "stk"), true),
        right: right === "C" ? "call" : "put",
      }
      : null,
    orderTypes: option ? ["limit"] : ["market", "limit"],
  })
}
export function normalizeQuote(
  row: Row,
  instrument: Instrument,
  now: number,
): Quote {
  if (nonempty(row, "instId") !== instrument.id) {
    throw failure("NO_DATA", "OKX returned a different instrument")
  }
  const sourceAt = timestamp(text(row, "ts"))
  if (sourceAt > now) throw failure("NO_DATA", "OKX quote is future-dated")
  if (["bidPx", "askPx", "last"].every(key => text(row, key) === "")) {
    throw failure("NO_DATA", "OKX has no price for this instrument")
  }
  return decode(Quote, {
    instrument: { venue: "okx", id: instrument.id },
    currency: instrument.priceCurrency,
    bid: nullableDecimal(row, "bidPx"),
    ask: nullableDecimal(row, "askPx"),
    last: nullableDecimal(row, "last"),
    mode: "live",
    sourceAt,
    receivedAt: now,
    marketOpen: null,
  })
}
export interface Metadata {
  readonly list: (
    kind: Kind,
    authenticated?: boolean,
    family?: string,
  ) => Effect.Effect<ReadonlyArray<Row>, AdapterError>
  readonly qualify: (
    ref: InstrumentRef,
    authenticated?: boolean,
    allowInactive?: boolean,
  ) => Effect.Effect<Instrument, AdapterError>
}
export function createMetadata(client: Client): Metadata {
  const verified = new Map<string, Instrument>()
  const families = () =>
    Effect.gen(function*() {
      const data = yield* client.request(
        "GET",
        "/api/v5/public/underlying",
        [["instType", "OPTION"]],
        undefined,
        false,
        true,
      )
      return yield* checked(() => {
        if (
          data.length !== 1
          || !Array.isArray(data[0])
          || data[0].length > 8
          || !data[0].every((value: unknown) =>
            typeof value === "string" && /^[A-Z0-9]+-[A-Z0-9]+$/.test(value)
          )
        ) throw failure("NO_DATA", "Invalid OKX option families")
        return data[0] as string[]
      })
    })
  const list: Metadata["list"] = (kind, authenticated = false, family) =>
    Effect.gen(function*() {
      if (kind !== "spot" && kind !== "option") {
        return yield* Effect.fail(
          failure("UNSUPPORTED", "OKX does not provide stock instruments"),
        )
      }
      const selected = kind === "spot"
        ? [""]
        : family
        ? [family]
        : yield* families()
      const result: Row[] = []
      for (const value of selected) {
        const query: Array<[string, string]> = [[
          "instType",
          kind === "spot" ? "SPOT" : "OPTION",
        ]]
        if (value) query.push(["instFamily", value])
        const data = yield* client.get(
          authenticated
            ? "/api/v5/account/instruments"
            : "/api/v5/public/instruments",
          query,
          authenticated,
        )
        yield* checked(() => {
          if (data.length > 10_000) {
            throw failure(
              "NO_DATA",
              "OKX instrument universe exceeds the supported bound",
            )
          }
          result.push(...rows(data))
        })
      }
      return result
    })
  const qualify: Metadata["qualify"] = (
    ref,
    authenticated = false,
    allowInactive = false,
  ) =>
    Effect.gen(function*() {
      yield* checked(() => {
        if (
          ref.venue !== "okx"
          || !/^[A-Z0-9]+-[A-Z0-9]+(?:-\d{6}-\d+(?:\.\d+)?-[CP])?$/.test(
            ref.id,
          )
        ) {
          throw failure(
            "UNSUPPORTED",
            "An exact OKX SPOT or OPTION reference is required",
          )
        }
      })
      const option = ref.id.split("-").length === 5
      const query: Array<[string, string]> = [[
        "instType",
        option ? "OPTION" : "SPOT",
      ], ["instId", ref.id]]
      if (option) {
        query.push([
          "instFamily",
          ref
            .id
            .split("-")
            .slice(0, 2)
            .join("-"),
        ])
      }
      const data = yield* client.get(
        authenticated
          ? "/api/v5/account/instruments"
          : "/api/v5/public/instruments",
        query,
        authenticated,
      )
      return yield* checked(() => {
        const matches = rows(data).filter(row => text(row, "instId") === ref.id)
        const prior = verified.get(ref.id)
        if (
          allowInactive && !authenticated && matches
              .length === 0 && prior
        ) return prior
        if (matches.length !== 1 || !matches[0]) {
          throw failure(
            authenticated ? "PERMISSION" : "NO_DATA",
            "Exact OKX instrument is unavailable",
          )
        }
        if (
          !allowInactive && text(matches[0], "state") !== "live"
        ) throw failure("MARKET_CLOSED", "OKX instrument is not live")
        const instrument = normalizeInstrument(record(matches[0]))
        verified.set(ref.id, instrument)
        return instrument
      })
    })
  return { list, qualify }
}
