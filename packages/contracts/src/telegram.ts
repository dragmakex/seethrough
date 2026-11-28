import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { InstrumentRef, Text, Timestamp } from "./broker"

/** Decimal text avoids truncating Telegram identifiers or authorizing via usernames. */
export const TelegramUserId = Schema.String.check(
  Schema.isPattern(/^[1-9]\d{0,15}$/),
)
export const TelegramChatId = Schema.String.check(
  Schema.isPattern(/^-?[1-9]\d{0,15}$/),
)
export const TelegramMessageId = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
export const TelegramMessageRef = Schema.Struct({
  chatId: TelegramChatId,
  messageId: TelegramMessageId,
})
export type TelegramMessageRef = typeof TelegramMessageRef.Type
/** Grounded news is shared by Telegram, React and active G2; never an order intent. */
export const NewsSource = Schema.Struct({
  id: Text,
  url: Schema.String.check(Schema.isPattern(/^https:\/\/[^\s/]+\/[^\s]*$/)),
  publisher: Text,
  publishedAt: Schema.NullOr(Timestamp),
  retrievedAt: Timestamp,
})
export type NewsSource = typeof NewsSource.Type
export const NewsItem = Schema.Struct({
  id: Text,
  assets: Schema.Array(InstrumentRef).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
  headline: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600)),
  sources: Schema.Array(NewsSource).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
  ),
  discoveredAt: Timestamp,
})
export type NewsItem = typeof NewsItem.Type
/** Server resolves source IDs against actual tool results before constructing NewsItem. */
export const NewsSelection = Schema.Struct({
  assetIds: Schema.Array(Text).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
  sourceIds: Schema.Array(Text).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
  ),
  headline: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600)),
})
export type NewsSelection = typeof NewsSelection.Type
export const TelegramSendReceipt = Schema.Struct({
  deliveryId: Text,
  newsId: Text,
  status: Schema.Literals(["sent", "unknown", "rejected"]),
  message: Schema.NullOr(TelegramMessageRef),
  updatedAt: Timestamp,
})
export type TelegramSendReceipt = typeof TelegramSendReceipt.Type
export class TelegramError
  extends Schema.TaggedErrorClass<TelegramError>()("TelegramError", {
    code: Schema.Literals([
      "AUTH_REQUIRED",
      "PERMISSION",
      "RATE_LIMIT",
      "REJECTED",
      "TRANSPORT",
    ]),
    message: Schema.String,
    outcome: Schema.Literals(["not_sent", "unknown"]),
  })
{}
/** Sends only persisted news to an explicitly opted-in paired private chat. */
export interface TelegramAdapter {
  readonly sendNews: (
    news: NewsItem,
    chatId: string,
    deliveryId: string,
  ) => Effect.Effect<TelegramSendReceipt, TelegramError>
}
