import * as Schema from "effect/Schema"
import { InstrumentRef, Text, Timestamp } from "./broker"

const Reason = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(240),
)
const Ids = Schema.Array(Text).check(Schema.isMaxLength(20))
/** Identity only: options must resolve to their verified underlying, never position sizes. */
export const NewsAsset = Schema.Struct({
  id: Text,
  instrument: InstrumentRef,
  label: Text,
  aliases: Schema.Array(Text).check(Schema.isMaxLength(8)),
})
export type NewsAsset = typeof NewsAsset.Type
export const NewsInterest = Schema.Struct({
  topicId: Text,
  assetIds: Ids,
  origin: Schema.Literals(["explicit", "holdings", "watchlist", "research"]),
  reason: Reason,
  evidenceIds: Ids,
  lastObservedAt: Timestamp,
  expiresAt: Schema.NullOr(Timestamp),
})
export type NewsInterest = typeof NewsInterest.Type
export const NewsInterestProfile = Schema.Struct({
  subscriptionId: Text,
  version: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  researchConsent: Schema.Boolean,
  holdingsVerifiedAt: Schema.NullOr(Timestamp),
  holdingsStale: Schema.Boolean,
  assets: Schema.Array(NewsAsset).check(Schema.isMaxLength(100)),
  watchlist: Schema.Array(InstrumentRef).check(Schema.isMaxLength(100)),
  interests: Schema.Array(NewsInterest).check(Schema.isMaxLength(100)),
  exclusions: Schema.Array(Text).check(Schema.isMaxLength(100)),
  updatedAt: Timestamp,
})
export type NewsInterestProfile = typeof NewsInterestProfile.Type
export const QuietHours = Schema.Struct({
  startMinute: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 1439 }),
  ),
  endMinute: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 1439 }),
  ),
  utcOffsetMinutes: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: -840, maximum: 840 }),
  ),
})
export type QuietHours = typeof QuietHours.Type
export const NewsSubscriptionUpdate = Schema.Struct({
  enabled: Schema.Boolean,
  researchConsent: Schema.Boolean,
  mutedUntil: Schema.NullOr(Timestamp),
  quietHours: Schema.NullOr(QuietHours),
})
export const NewsSubscription = Schema.Struct({
  id: Text,
  paired: Schema.Boolean,
  enabled: Schema.Boolean,
  researchConsent: Schema.Boolean,
  mutedUntil: Schema.NullOr(Timestamp),
  quietHours: Schema.NullOr(QuietHours),
  consentVersion: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  updatedAt: Timestamp,
})
export type NewsSubscription = typeof NewsSubscription.Type
export const NewsInterestUpdate = Schema.Struct({
  watchlist: Schema.Array(InstrumentRef).check(Schema.isMaxLength(100)),
  interests: Schema
    .Array(Schema.Struct({ topicId: Text, assetIds: Ids, reason: Reason }))
    .check(Schema.isMaxLength(100)),
  exclusions: Schema.Array(Text).check(Schema.isMaxLength(100)),
})
/** Model can only infer relevance within supplied assets and sanitized evidence IDs. */
export const NewsProfileUpdate = Schema.Struct({
  interests: Schema
    .Array(Schema.Struct({
      topicId: Text,
      assetIds: Ids,
      evidenceIds: Ids.check(Schema.isMinLength(1)),
      reason: Reason,
    }))
    .check(Schema.isMaxLength(20)),
})

/** Structured settings proposal; the server separately validates actual spoken consent. */
export const NewsVoiceAction = Schema.Struct({
  action: Schema.Literals([
    "pair",
    "subscribe",
    "unsubscribe",
    "watch",
    "unwatch",
    "mute",
    "reset",
    "research_on",
    "research_off",
  ]),
  instruments: Schema.Array(InstrumentRef).check(Schema.isMaxLength(20)),
  minutes: Schema.NullOr(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 43200 }),
    ),
  ),
})
export type NewsVoiceAction = typeof NewsVoiceAction.Type
