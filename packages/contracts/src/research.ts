import DecimalJs from "decimal.js"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  Account,
  AdapterError,
  DataMode,
  Decimal,
  Instrument,
  InstrumentRef,
  Kind,
  NonNegativeDecimal,
  OrderState,
  Position,
  PositiveDecimal,
  Quote,
  Text,
  Timestamp,
} from "./broker"
import { NewsItem, NewsSource } from "./telegram"

export const ResearchRequest = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  venue: Text,
  requestId: Text,
})
export type ResearchRequest = typeof ResearchRequest.Type
export const HistoryRange = Schema.Literals(["1d", "1w", "1m", "3m", "1y"])
export const HistoryInterval = Schema.Literals(["1m", "5m", "1h", "1d"])
export const HistoryRequest = Schema.Struct({
  instrument: InstrumentRef,
  range: HistoryRange,
  interval: HistoryInterval,
})
export type HistoryRequest = typeof HistoryRequest.Type
/** Zero is not a price: missing sessions are gaps, never zero-price points. */
export const HistoryBar = Schema.Struct({
  at: Timestamp,
  open: PositiveDecimal,
  high: PositiveDecimal,
  low: PositiveDecimal,
  close: PositiveDecimal,
  volume: Schema.NullOr(NonNegativeDecimal),
})
const validBars = (bars: ReadonlyArray<typeof HistoryBar.Type>) =>
  bars.every((b, i) =>
    (i === 0 || b.at > bars[i - 1]!.at)
    && new DecimalJs(b.high).gte(b.low)
    && new DecimalJs(b.high).gte(b.open)
    && new DecimalJs(b.high).gte(b.close)
    && new DecimalJs(b.low).lte(b.open)
    && new DecimalJs(b.low).lte(b.close)
  )
export const HistoryData = Schema
  .Struct({
    instrument: Instrument,
    currency: Text,
    range: HistoryRange,
    interval: HistoryInterval,
    timezone: Text,
    session: Text,
    volumeUnit: Text,
    adjustment: Schema.Literals(["none", "split", "split_dividend", "unknown"]),
    mode: DataMode,
    sourceAt: Schema.NullOr(Timestamp),
    receivedAt: Timestamp,
    partial: Schema.Boolean,
    bars: Schema.Array(HistoryBar).check(
      Schema.isMaxLength(240),
      Schema.makeFilter(validBars),
    ),
  })
  .check(
    Schema.makeFilter((d) =>
      d.currency === d.instrument.priceCurrency
      && d
        .bars
        .every(b => b.at <= d.receivedAt)
      && (d.sourceAt === null || d.sourceAt <= d.receivedAt)
    ),
  )
export type HistoryData = typeof HistoryData.Type
export const DiscoveryRequest = Schema.Struct({
  venue: Text,
  kind: Kind,
  scope: Text,
  metric: Schema.Literals(["volume", "change_percent", "open_interest"]),
  window: Schema.Literals(["24h", "session"]),
  limit: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(20),
  ),
  underlying: Schema.optional(Text),
  expiry: Schema.optional(Text),
})
export type DiscoveryRequest = typeof DiscoveryRequest.Type
/** Reason is connector-supplied, derived from the same facts as value; never model narrative. */
export const DiscoveryItem = Schema
  .Struct({
    instrument: Instrument,
    value: Decimal,
    unit: Text,
    reason: Schema.NullOr(Text),
    quote: Schema.NullOr(Quote),
    volume: Schema.NullOr(NonNegativeDecimal),
    openInterest: Schema.NullOr(NonNegativeDecimal),
    greeks: Position.fields.greeks,
  })
  .check(
    Schema.makeFilter(item =>
      item.instrument.kind !== "option" || (item
            .instrument
            .option !== null && item
            .instrument
            .quantityUnit === "contract")
    ),
  )
export const DiscoveryData = Schema
  .Struct({
    venue: Text,
    kind: Kind,
    metric: DiscoveryRequest.fields.metric,
    window: DiscoveryRequest.fields.window,
    universe: Text,
    mode: DataMode,
    sourceAt: Schema.NullOr(Timestamp),
    receivedAt: Timestamp,
    items: Schema.Array(DiscoveryItem).check(Schema.isMaxLength(20)),
  })
  .check(
    Schema.makeFilter(d =>
      d.items.every((x, i) =>
        x.instrument.venue === d.venue
        && x
            .instrument
            .kind === d.kind
        && (!x.quote || (x.quote.instrument.id === x.instrument.id && x
              .quote
              .instrument
              .venue === d.venue && x
              .quote
              .currency === x.instrument.priceCurrency))
        && !d.items.slice(0, i).some(y => y.instrument.id === x.instrument.id)
      ) && (d.sourceAt === null || d.sourceAt <= d.receivedAt)
    ),
  )
export type DiscoveryData = typeof DiscoveryData.Type
/** Honest per-venue research capability; unavailable features are reported, not silently substituted. */
export const MarketDataCapabilities = Schema.Struct({
  venue: Text,
  history: Schema.Boolean,
  discovery: Schema.Boolean,
  optionChains: Schema.Boolean,
  coverage: Text,
})
export type MarketDataCapabilities = typeof MarketDataCapabilities.Type
export interface MarketDataService {
  readonly capabilities: MarketDataCapabilities
  readonly history: (
    request: HistoryRequest,
  ) => Effect.Effect<HistoryData, AdapterError>
  readonly discover: (
    request: DiscoveryRequest,
  ) => Effect.Effect<DiscoveryData, AdapterError>
}
const metadata = {
  id: Text,
  sessionId: Text,
  requestId: Text,
  provider: Text,
  venue: Text,
  instruments: Schema.Array(InstrumentRef).check(Schema.isMaxLength(50)),
  sourceAt: Schema.NullOr(Timestamp),
  receivedAt: Timestamp,
  mode: DataMode,
  currency: Schema.NullOr(Text),
  units: Schema.Array(Text),
  coverage: Text,
}
export const ResearchDataset = Schema.Union([
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("history"),
    data: HistoryData,
  }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("discovery"),
    data: DiscoveryData,
  }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("account"),
    data: Account,
  }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("positions"),
    data: Schema.Array(Position).check(Schema.isMaxLength(50)),
  }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("instruments"),
    data: Schema.Array(Instrument).check(Schema.isMaxLength(50)),
  }),
  Schema.Struct({ ...metadata, kind: Schema.Literal("quote"), data: Quote }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("orders"),
    data: Schema.Array(OrderState).check(Schema.isMaxLength(50)),
  }),
  Schema.Struct({
    ...metadata,
    kind: Schema.Literal("news"),
    data: Schema.Array(NewsItem).check(Schema.isMaxLength(20)),
  }),
])
export type ResearchDataset = typeof ResearchDataset.Type
const ids = Schema.Array(Text).check(Schema.isMaxLength(20))
/** Narrative is bounded model text; the server hydrates all displayed numbers from canonical facts. */
const narrative = Schema.optional(Schema.String.check(Schema.isMaxLength(600)))
export const PresentationSelection = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("summary"),
    resultIds: ids.check(Schema.isMinLength(1)),
    sourceIds: ids,
    text: narrative,
  }),
  Schema.Struct({
    kind: Schema.Literals(["chart", "ranking", "options"]),
    resultId: Text,
    itemIds: ids,
    text: narrative,
  }),
])
export type PresentationSelection = typeof PresentationSelection.Type
export const SummaryFact = Schema.Struct({
  id: Text,
  label: Text,
  value: Schema.String.check(Schema.isMaxLength(600)),
  unit: Schema.String.check(Schema.isMaxLength(256)),
  resultId: Text,
})
export const Presentation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("summary"),
    requestId: Text,
    headline: Text,
    body: Schema.String.check(Schema.isMaxLength(4000)),
    facts: Schema.Array(SummaryFact).check(Schema.isMaxLength(100)),
    sources: Schema.Array(NewsSource).check(Schema.isMaxLength(20)),
    datasets: Schema.Array(ResearchDataset).check(Schema.isMaxLength(8)),
  }),
  Schema.Struct({
    kind: Schema.Literal("chart"),
    requestId: Text,
    dataset: HistoryData,
    requestedRange: HistoryRange,
    gaps: Schema.Array(Timestamp).check(Schema.isMaxLength(240)),
  }),
  Schema.Struct({
    kind: Schema.Literals(["ranking", "options"]),
    requestId: Text,
    dataset: DiscoveryData,
  }),
])
export type Presentation = typeof Presentation.Type
