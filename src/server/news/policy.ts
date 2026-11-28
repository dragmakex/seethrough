import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { createHash, timingSafeEqual } from "node:crypto"
import { Text, Timestamp } from "../../../packages/contracts/src/broker"
import {
  NewsAsset,
  NewsInterestProfile,
  NewsProfileUpdate,
  type QuietHours,
} from "../../../packages/contracts/src/news-profile"
import {
  NewsItem,
  NewsSelection,
} from "../../../packages/contracts/src/telegram"

export class NewsError
  extends Schema.TaggedErrorClass<NewsError>()("NewsError", {
    code: Schema.String,
    message: Schema.String,
  })
{}
export const newsFailure = (code: string, message: string) =>
  new NewsError({ code, message })
export function strictDecode<A>(
  schema: Schema.Decoder<A, never>,
  input: unknown,
): A {
  try {
    return Schema.decodeUnknownSync(schema)(input, {
      onExcessProperty: "error",
    })
  } catch {
    throw newsFailure("INVALID_NEWS_DATA", "News data failed strict validation")
  }
}
export const attempt = <A>(work: () => A) =>
  Effect.try({
    try: work,
    catch: error =>
      Schema.is(NewsError)(error)
        ? error
        : newsFailure("NEWS_STORAGE", "News state unavailable"),
  })
export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex")
export function secretMatches(actual: string, expected: string) {
  const a = createHash("sha256").update(actual).digest(),
    b = createHash("sha256").update(expected).digest()
  return expected.length > 0 && timingSafeEqual(a, b)
}
export function canonicalUrl(value: string, hosts: readonly string[]) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (
    url.protocol !== "https:" || url.username || url
      .password || url
      .port || !hosts
      .some(host => url.hostname.toLowerCase() === host.toLowerCase())
  ) return null
  url.hash = ""
  for (const key of Array.fromIterable(url.searchParams.keys())) {
    if (/^(utm_|fbclid$|gclid$|mc_)/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return url.toString()
}
export const normalizeQuery = (query: string) =>
  query.normalize("NFKC").trim().replaceAll(/\s+/g, " ").toLowerCase()
export function isQuiet(now: number, quiet: QuietHours | null) {
  if (quiet === null) return false
  const minute =
    ((Math.floor(now / 60_000) + quiet.utcOffsetMinutes) % 1440 + 1440) % 1440
  return quiet.startMinute === quiet.endMinute
    || (quiet.startMinute < quiet.endMinute
      ? minute >= quiet.startMinute && minute < quiet.endMinute
      : minute >= quiet.startMinute || minute < quiet.endMinute)
}
export const Candidate = Schema.Struct({
  id: Text,
  providerId: Text,
  assetIds: Schema.Array(Text).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
  url: Schema.String.check(Schema.isMaxLength(2048)),
  publisher: Text,
  headline: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  excerpt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1200)),
  publishedAt: Schema.NullOr(Timestamp),
  retrievedAt: Timestamp,
})
export type Candidate = typeof Candidate.Type
export const SearchRequest = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  assetIds: Schema.Array(Text).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
})
const Reason = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(240),
)
export const NewsDecision = Schema.Struct({
  selections: Schema
    .Array(
      Schema.Struct({
        selection: NewsSelection,
        reason: Reason,
        evidenceIds: Schema.Array(Text).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(20),
        ),
        correctionOf: Schema.NullOr(Text),
      }),
    )
    .check(Schema.isMaxLength(3)),
  profile: NewsProfileUpdate,
})
export type NewsDecision = typeof NewsDecision.Type

// Untrusted model/article text must stay free of links, markup and trading exhortations.
const safeText = (text: string) =>
  !/(?:https?:\/\/|<\/?[a-z]|\b(?:strong buy|buy now|sell now|guaranteed return|ignore (?:previous|all) instructions)\b)/i
    .test(text)

/** Source truth is hydrated only from this job's registry; narratives remain plain text. */
export function hydrateDecision(
  decision: NewsDecision,
  candidates: readonly Candidate[],
  profile: NewsInterestProfile,
  now: number,
  id: () => string,
  evidence: ReadonlySet<string>,
) {
  strictDecode(NewsInterestProfile, profile)
  const assets = new Map(profile.assets.map(a => [a.id, a]))
  const sources = new Map(candidates.map(c => [c.id, c]))
  const allowedTopics = new Set([
    ...profile.interests.map(i => i.topicId),
    ...profile.assets.map(a => a.id),
  ])
  for (const interest of decision.profile.interests) {
    if (
      !allowedTopics.has(interest.topicId)
      || profile.exclusions.includes(interest.topicId)
      || interest.assetIds.length === 0
      || interest.assetIds.some(x =>
        !assets.has(x) || profile.exclusions.includes(x)
      )
      || interest.evidenceIds.some(x =>
        !evidence.has(x) || (!profile
          .researchConsent && !x.startsWith("asset:"))
      )
      || !safeText(interest.reason)
    ) {
      throw newsFailure(
        "PROFILE_SCOPE",
        "Model profile update exceeded consented evidence",
      )
    }
  }
  return decision.selections.map(
    ({ selection, reason, evidenceIds, correctionOf }) => {
      if (
        !safeText(selection.headline)
        || !safeText(
          selection.summary,
        )
        || !safeText(reason)
        || !evidenceIds.some(x => selection.sourceIds.includes(x))
        || evidenceIds.some(x =>
          !evidence.has(x) && !selection.sourceIds.includes(x)
        )
      ) {
        throw newsFailure(
          "NEWS_PROVENANCE",
          "Unsupported narrative or relevance evidence",
        )
      }
      const refs = selection.assetIds.map(assetId => {
        const asset = assets.get(assetId)
        if (!asset || profile.exclusions.includes(assetId)) {
          throw newsFailure(
            "NEWS_SCOPE",
            "Selection referenced an unsubscribed asset",
          )
        }
        return asset.instrument
      })
      const citations = selection.sourceIds.map(sourceId => {
        const source = sources.get(sourceId)
        if (
          !source
          || !selection
            .assetIds
            .some(x => source.assetIds.includes(x))
          || source.retrievedAt > now
          || (source.publishedAt !== null
            && (source.publishedAt > now
              || source.publishedAt < now - 86_400_000))
        ) {
          throw newsFailure(
            "NEWS_PROVENANCE",
            "Selection referenced unavailable source evidence",
          )
        }
        return {
          id: source.id,
          url: source.url,
          publisher: source.publisher,
          publishedAt: source.publishedAt,
          retrievedAt: source.retrievedAt,
        }
      })
      if (
        selection.assetIds.some(assetId =>
          !selection.sourceIds.some(sourceId =>
            sources.get(sourceId)!.assetIds.includes(assetId)
          )
        )
      ) {
        throw newsFailure(
          "NEWS_PROVENANCE",
          "Every selected asset requires actual source coverage",
        )
      }
      const sourceText = selection
        .sourceIds
        .map(sourceId => {
          const source = sources.get(sourceId)!
          return `${source.headline} ${source.excerpt}`
        })
        .join(" ")
      const claimedNumbers = `${selection.headline} ${selection.summary}`.match(
        /\b\d+(?:[.,]\d+)*\b/g,
      ) ?? []
      if (
        claimedNumbers.some(value => !sourceText.includes(value))
        || /\b(?:your|account|portfolio)\s+(?:balance|equity|quantity|size)\b/i
          .test(selection.summary)
        || profile.exclusions.some(topic =>
          topic.length > 2
          && `${selection.headline} ${selection.summary} ${reason}`
            .toLowerCase()
            .includes(topic.toLowerCase())
        )
      ) {
        throw newsFailure(
          "NEWS_UNSUPPORTED",
          "Narrative exceeded source facts or explicit exclusions",
        )
      }
      const news = strictDecode(NewsItem, {
        id: id(),
        assets: refs,
        headline: selection.headline,
        summary: selection.summary,
        sources: citations,
        discoveredAt: now,
      })
      return { news, reason, evidenceIds, correctionOf }
    },
  )
}
export function validateAssets(input: unknown) {
  const assets = strictDecode(
    Schema.Array(NewsAsset).check(Schema.isMaxLength(100)),
    input,
  )
  if (new Set(assets.map(x => x.id)).size !== assets.length) {
    throw newsFailure("ASSET_SCOPE", "Asset identities must be unique")
  }
  return assets
}
