import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/** Finite plain decimal text. Sign is allowed for balances, PnL and positions. */
export const Decimal = Schema.String.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/),
)
export type Decimal = typeof Decimal.Type
export const PositiveDecimal = Schema.String.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^(?=[\d.]*[1-9])(?:0|[1-9]\d*)(?:\.\d+)?$/),
)
export const NonNegativeDecimal = Schema.String.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
)
export const Text = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)
export const Timestamp = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
export const VenueId = Text
export type VenueId = typeof VenueId.Type
export const Kind = Schema.Literals(["stock", "spot", "option"])
export type Kind = typeof Kind.Type
export const DataMode = Schema.Literals([
  "live",
  "delayed",
  "frozen",
  "unavailable",
])
export type DataMode = typeof DataMode.Type
export const Money = Schema.Struct({ amount: Decimal, currency: Text })
export type Money = typeof Money.Type
export const InstrumentRef = Schema.Struct({ venue: VenueId, id: Text })
export type InstrumentRef = typeof InstrumentRef.Type
export const OptionTerms = Schema.Struct({
  underlying: Text,
  expiry: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  strike: PositiveDecimal,
  right: Schema.Literals(["call", "put"]),
})
export type OptionTerms = typeof OptionTerms.Type
export const OrderType = Schema.Literals(["market", "limit"])
export const Instrument = Schema.Struct({
  ...InstrumentRef.fields,
  symbol: Text,
  name: Text,
  kind: Kind,
  quantityUnit: Schema.Literals(["share", "base_asset", "contract"]),
  priceCurrency: Text,
  settlementCurrency: Text,
  tickSize: PositiveDecimal,
  lotSize: PositiveDecimal,
  minQuantity: PositiveDecimal,
  contractValue: PositiveDecimal,
  contractValueCurrency: Text,
  option: Schema.NullOr(OptionTerms),
  orderTypes: Schema.Array(OrderType),
})
export type Instrument = typeof Instrument.Type
export const Quote = Schema.Struct({
  instrument: InstrumentRef,
  bid: Schema.NullOr(NonNegativeDecimal),
  ask: Schema.NullOr(NonNegativeDecimal),
  last: Schema.NullOr(NonNegativeDecimal),
  currency: Text,
  mode: DataMode,
  sourceAt: Schema.NullOr(Timestamp),
  receivedAt: Timestamp,
  marketOpen: Schema.NullOr(Schema.Boolean),
})
export type Quote = typeof Quote.Type
export const Account = Schema.Struct({
  venue: VenueId,
  accountId: Text,
  environment: Schema.Literals(["paper", "demo"]),
  equity: Schema.NullOr(Money),
  available: Schema.Array(Money),
  dayPnl: Schema.NullOr(Money),
  receivedAt: Timestamp,
})
export type Account = typeof Account.Type
export const Position = Schema.Struct({
  instrument: Instrument,
  quantity: Decimal,
  averageCost: Schema.NullOr(Money),
  unrealizedPnl: Schema.NullOr(Money),
  greeks: Schema.NullOr(Schema.Struct({
    delta: Schema.NullOr(Decimal),
    gamma: Schema.NullOr(Decimal),
    theta: Schema.NullOr(Decimal),
    vega: Schema.NullOr(Decimal),
  })),
  receivedAt: Timestamp,
})
export type Position = typeof Position.Type
export const QuantityIntent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("units"), value: PositiveDecimal }),
  Schema.Struct({
    kind: Schema.Literal("budget"),
    value: Schema.Struct({ amount: PositiveDecimal, currency: Text }),
  }),
  Schema.Struct({
    kind: Schema.Literal("position_fraction"),
    value: Schema.String.check(
      Schema.isPattern(/^(?:0\.\d*[1-9]\d*|1(?:\.0+)?)$/),
      Schema.isMaxLength(120),
    ),
  }),
])
export type QuantityIntent = typeof QuantityIntent.Type
export const Intent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("place"),
    instrument: InstrumentRef,
    side: Schema.Literals(["buy", "sell"]),
    quantity: QuantityIntent,
    orderType: OrderType,
    limitPrice: Schema.NullOr(PositiveDecimal),
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel"),
    instrument: InstrumentRef,
    venueOrderId: Text,
  }),
])
export type Intent = typeof Intent.Type
export const PreparedOrder = Schema.Struct({
  instrument: Instrument,
  accountId: Text,
  side: Schema.Literals(["buy", "sell"]),
  quantity: PositiveDecimal,
  orderType: OrderType,
  limitPrice: Schema.NullOr(PositiveDecimal),
  timeInForce: Schema.Literals(["DAY", "GTC"]),
  closeOnly: Schema.Boolean,
})
export type PreparedOrder = typeof PreparedOrder.Type
export const OrderRef = Schema.Struct({
  venue: VenueId,
  accountId: Text,
  instrument: InstrumentRef,
  clientOrderId: Text,
  venueOrderId: Schema.NullOr(Text),
})
export type OrderRef = typeof OrderRef.Type
export const OrderStatus = Schema.Literals([
  "submitting",
  "working",
  "partial",
  "filled",
  "cancel_pending",
  "canceled",
  "rejected",
  "unknown",
])
export type OrderStatus = typeof OrderStatus.Type
export const OrderState = Schema.Struct({
  ...OrderRef.fields,
  status: OrderStatus,
  requestedQuantity: PositiveDecimal,
  filledQuantity: NonNegativeDecimal,
  remainingQuantity: NonNegativeDecimal,
  averageFillPrice: Schema.NullOr(Money),
  updatedAt: Timestamp,
  reason: Schema.NullOr(Text),
})
export type OrderState = typeof OrderState.Type
export const Preview = Schema.Struct({
  order: PreparedOrder,
  quote: Quote,
  maximumOutlay: Schema.NullOr(Money),
  projectedQuantity: Decimal,
  warnings: Schema.Array(Text),
})
export type Preview = typeof Preview.Type
export const Capabilities = Schema.Struct({
  venue: VenueId,
  label: Text,
  environment: Schema.Literals(["paper", "demo"]),
  kinds: Schema.Array(Kind),
  canRead: Schema.Boolean,
  canPlace: Schema.Boolean,
  canCancel: Schema.Boolean,
})
export type Capabilities = typeof Capabilities.Type
export class AdapterError
  extends Schema.TaggedErrorClass<AdapterError>()("AdapterError", {
    code: Schema.Literals([
      "AUTH_REQUIRED",
      "PERMISSION",
      "UNSUPPORTED",
      "MARKET_CLOSED",
      "NO_DATA",
      "STALE",
      "RATE_LIMIT",
      "REJECTED",
      "TRANSPORT",
    ]),
    message: Schema.String,
    outcome: Schema.NullOr(Schema.Literals(["not_sent", "unknown"])),
  })
{}
export interface SearchQuery {
  readonly text: string
  readonly kind?: Kind
  readonly option?: Partial<OptionTerms>
  readonly limit: number
}

/** Effects are lazy. Preview is read-only; submit/cancel require persisted authorization upstream. */
export interface BrokerAdapter {
  readonly capabilities: Capabilities
  readonly connect: () => Effect.Effect<void, AdapterError>
  readonly search: (
    query: SearchQuery,
  ) => Effect.Effect<ReadonlyArray<Instrument>, AdapterError>
  readonly quote: (ref: InstrumentRef) => Effect.Effect<Quote, AdapterError>
  readonly account: () => Effect.Effect<Account, AdapterError>
  readonly positions: () => Effect.Effect<ReadonlyArray<Position>, AdapterError>
  readonly orders: () => Effect.Effect<ReadonlyArray<OrderState>, AdapterError>
  readonly preview: (
    order: PreparedOrder,
  ) => Effect.Effect<Preview, AdapterError>
  readonly submit: (
    order: PreparedOrder,
    clientOrderId: string,
  ) => Effect.Effect<OrderState, AdapterError>
  readonly cancel: (
    ref: OrderRef,
    cancelRequestId: string,
  ) => Effect.Effect<OrderState, AdapterError>
  readonly reconcile: (ref: OrderRef) => Effect.Effect<OrderState, AdapterError>
  readonly disconnect: () => Effect.Effect<void, AdapterError>
}
