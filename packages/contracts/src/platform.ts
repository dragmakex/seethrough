import * as Schema from "effect/Schema"
import {
  Account,
  Capabilities,
  InstrumentRef,
  OrderState,
  Position,
  PositiveDecimal,
  PreparedOrder,
  Preview,
  Quote,
  Text,
  Timestamp,
} from "./broker"
import { Presentation } from "./research"
import { NewsItem } from "./telegram"

export {
  PlatformError,
} from "./errors"
export const Review = Schema.Struct({
  id: Text,
  token: Schema.String,
  ticketHash: Text,
  expiresAt: Timestamp,
  createdAt: Timestamp,
  venue: Text,
  accountSuffix: Text,
  environment: Schema.Literals(["paper", "demo"]),
  kind: Schema.Literals(["place", "cancel"]),
  order: Schema.NullOr(PreparedOrder),
  cancel: Schema.NullOr(OrderState),
  preview: Schema.NullOr(Preview),
  warnings: Schema.Array(Text),
  defaultChoice: Schema.Literal("NO"),
})
export type Review = typeof Review.Type
export const ReceiptSnapshot = Schema.Struct({
  account: Account,
  positions: Schema.Array(Position),
  observedAt: Timestamp,
})
export type ReceiptSnapshot = typeof ReceiptSnapshot.Type
export const OperationReceipt = Schema.Struct({
  id: Text,
  review: Review,
  state: OrderState,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  before: Schema.NullOr(ReceiptSnapshot),
  after: Schema.NullOr(ReceiptSnapshot),
})
export type OperationReceipt = typeof OperationReceipt.Type
export const Alert = Schema.Struct({
  id: Text,
  instrument: InstrumentRef,
  direction: Schema.Literals(["above", "below"]),
  price: PositiveDecimal,
  triggeredAt: Schema.NullOr(Timestamp),
  quote: Schema.NullOr(Quote),
})
export type Alert = typeof Alert.Type
export const Readiness = Schema.Struct({
  venue: Text,
  ready: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
})
export const PlatformState = Schema.Struct({
  seq: Timestamp,
  serverAt: Timestamp,
  venues: Schema.Array(Capabilities),
  accounts: Schema.Array(Account),
  positions: Schema.Array(Position),
  orders: Schema.Array(OrderState),
  review: Schema.NullOr(Review),
  receipt: Schema.NullOr(OperationReceipt),
  presentation: Schema.NullOr(Presentation),
  news: Schema.Array(NewsItem),
  alerts: Schema.Array(Alert),
  readiness: Schema.Array(Readiness),
})
export type PlatformState = typeof PlatformState.Type
export const AssistantResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("presentation"),
    presentation: Presentation,
  }),
  Schema.Struct({ kind: Schema.Literal("proposal"), review: Review }),
  Schema.Struct({
    kind: Schema.Literal("telegram_pairing"),
    url: Schema.String.check(
      Schema.isPattern(
        /^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$/,
      ),
    ),
    expiresAt: Timestamp,
    text: Schema.String.check(Schema.isMaxLength(600)),
  }),
  Schema.Struct({
    kind: Schema.Literal("question"),
    text: Schema.String.check(Schema.isMaxLength(600)),
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    text: Schema.String.check(Schema.isMaxLength(1000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("error"),
    code: Text,
    message: Schema.String,
  }),
])
export type AssistantResponse = typeof AssistantResponse.Type
export const PairRequest = Schema.Struct({
  code: Schema.String.check(Schema.isPattern(/^\d{6}$/)),
})
export const IntentRequest = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  venue: Text,
  requestId: Text,
})
export const ConfirmRequest = Schema.Struct({ token: Text, ticketHash: Text })

/** Setup-only credentials: never persist these fields in client storage or analytics. */
export const OkxConnectionRequest = Schema.Struct({
  apiKey: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
  apiSecret: Schema.String.check(
    Schema.isMinLength(8),
    Schema.isMaxLength(256),
  ),
  passphrase: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
})
export type OkxConnectionRequest = typeof OkxConnectionRequest.Type

/** One utterance: hold to talk, release to send. 16 kHz mono signed 16-bit PCM is 32,000 bytes per second. */
export const VOICE_MAX_MS = 30_000
export const VOICE_MAX_PCM_BYTES = VOICE_MAX_MS / 1000 * 32_000
