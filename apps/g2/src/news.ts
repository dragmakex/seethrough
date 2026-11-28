import * as Effect from "effect/Effect"
import type { InstrumentRef } from "../../../packages/contracts/src/broker"
import type {
  NewsAsset,
  NewsInterestProfile,
  NewsInterestUpdate,
  NewsSubscription,
  QuietHours,
} from "../../../packages/contracts/src/news-profile"
import type { G2Api } from "./api"
import { type Action, type NativeView, type Page, pages } from "./views"

export type NewsOperation =
  | {
    readonly op:
      | "load"
      | "pair"
      | "enable"
      | "inferenceOn"
      | "inferenceOff"
      | "mute"
      | "unmute"
      | "unsubscribe"
      | "reset"
  }
  | { readonly op: "quiet"; readonly quiet: QuietHours | null }
  | { readonly op: "watch" | "unwatch"; readonly instrument: InstrumentRef }
  | {
    readonly op: "follow" | "unfollow" | "exclude" | "include"
    readonly topicId: string
    readonly assetIds: readonly string[]
  }
  | { readonly op: "why"; readonly id: string }
export type NewsAction = {
  readonly kind: "newsAction"
  readonly operation: NewsOperation
}
export interface NewsSnapshot {
  readonly subscription: NewsSubscription
  readonly profile: NewsInterestProfile
}
export type NewsPage = {
  readonly kind: "newsSettings"
  readonly data: NewsSnapshot
  readonly section:
    | "home"
    | "assets"
    | "watchlist"
    | "watchItem"
    | "interests"
    | "exclusions"
    | "asset"
    | "interest"
    | "confirm"
    | "quiet"
  readonly offset: number
  readonly part: number
  readonly asset?: NewsAsset
  readonly topicId?: string
  readonly operation?: NewsOperation
  readonly quiet?: QuietHours
  readonly instrument?: InstrumentRef
}
const sameRef = (a: InstrumentRef, b: InstrumentRef) =>
  a.venue === b.venue && a.id === b.id
const command = (operation: NewsOperation): NewsAction => ({
  kind: "newsAction",
  operation,
})
const clock = (minute: number) =>
  `${Math.floor(minute / 60).toString().padStart(2, "0")}:${
    (minute % 60).toString().padStart(2, "0")
  }`

/** Preserve only explicit preferences; holdings and inferred interests remain server-owned. */
export function explicitNewsPreferences(
  profile: NewsInterestProfile,
): {
  -readonly [K in keyof typeof NewsInterestUpdate.Type]:
    (typeof NewsInterestUpdate.Type)[K]
} {
  return {
    watchlist: profile.watchlist,
    interests: profile.interests.filter(item => item.origin === "explicit").map(
      ({ topicId, assetIds, reason }) => ({ topicId, assetIds, reason }),
    ),
    exclusions: profile.exclusions,
  }
}

export function newsSettingsView(page: NewsPage): NativeView {
  const { profile, subscription } = page.data
  const navigate = (
    section: NewsPage["section"],
    extra: Partial<NewsPage> = {},
  ): Action => ({
    kind: "page",
    page: { ...page, section, offset: 0, part: 0, ...extra },
  })
  const confirm = (operation: NewsOperation): Action =>
    navigate("confirm", { operation })
  const entries: [string, Action][] = []
  let title = "News settings", body = "Information only. No trade authority."
  switch (page.section) {
    case "home":
      body = `${
        subscription.paired ? "Bot paired" : "Bot not paired"
      }; delivery ${subscription.enabled ? "ON" : "OFF"}\nResearch inference ${
        subscription.researchConsent ? "ON" : "OFF"
      }\n${
        subscription.mutedUntil && subscription.mutedUntil > Date.now()
          ? `Muted until ${new Date(subscription.mutedUntil).toISOString()}`
          : "Not muted"
      }`
      entries.push(
        ["Refresh status", command({ op: "load" })],
        ["Pair Telegram bot", command({ op: "pair" })],
        [
          subscription.enabled
            ? "Unsubscribe"
            : "Review delivery opt-in",
          confirm({ op: subscription.enabled ? "unsubscribe" : "enable" }),
        ],
        [
          subscription.researchConsent
            ? "Disable research inference"
            : "Review inference consent",
          subscription.researchConsent
            ? command({ op: "inferenceOff" })
            : confirm({ op: "inferenceOn" }),
        ],
        ["Mute for 24 hours", command({ op: "mute" })],
        ["Unmute", command({ op: "unmute" })],
        [
          "Quiet hours",
          navigate("quiet", {
            quiet: subscription.quietHours
              ?? { startMinute: 1320, endMinute: 420, utcOffsetMinutes: 0 },
          }),
        ],
        ["Assets / watchlist", navigate("assets")],
        ["Interests", navigate("interests")],
        ["Exclusions", navigate("exclusions")],
        ["Reset inferred interests", confirm({ op: "reset" })],
      )
      break
    case "assets":
      title = "News assets"
      body = `Verified holdings ${
        profile.holdingsStale ? "STALE" : "current"
      }; ${
        profile.holdingsVerifiedAt === null
          ? "not verified yet"
          : new Date(profile.holdingsVerifiedAt).toISOString()
      }. Add from a native quote or story.`
      entries.push(["Watchlist entries", navigate("watchlist")])
      entries.push(
        ...profile.assets.map(asset =>
          [
            `${asset.label}${
              profile
                  .watchlist
                  .some(ref =>
                    sameRef(
                      ref,
                      asset.instrument,
                    )
                  )
                ? " [watch]"
                : ""
            }`,
            navigate("asset", { asset }),
          ] as [string, Action]
        ),
      )
      break
    case "watchlist":
      title = "News watchlist"
      body =
        "Verified instrument references, including excluded assets. Select to inspect or remove."
      entries.push(
        ...profile.watchlist.map(instrument =>
          [
            `${instrument.venue}:${instrument.id}`,
            navigate("watchItem", { instrument }),
          ] as [string, Action]
        ),
      )
      break
    case "watchItem":
      title = "Watchlist instrument"
      body = page.instrument
        ? `${page.instrument.venue}:${page.instrument.id}\nExplicit watchlist entry. Removing does not remove a real holding.`
        : "No watchlist entry selected."
      if (page.instrument) {
        entries.push([
          "Remove from watchlist",
          confirm({ op: "unwatch", instrument: page.instrument }),
        ])
      }
      break
    case "asset": {
      const asset = page.asset
      if (!asset) break
      title = asset.label
      body =
        `Verified ${asset.id}\n${asset.instrument.venue}:${asset.instrument.id}`
      const watching = profile.watchlist.some(ref =>
        sameRef(ref, asset.instrument)
      )
      const followed = profile.interests.some(item =>
        item.origin === "explicit" && item.topicId === asset.id
      )
      const excluded = profile.exclusions.includes(asset.id)
      entries.push([
        watching ? "Remove from watchlist" : "Add to watchlist",
        watching
          ? confirm({ op: "unwatch", instrument: asset.instrument })
          : command({ op: "watch", instrument: asset.instrument }),
      ], [
        followed ? "Remove explicit interest" : "Follow asset interest",
        command({
          op: followed ? "unfollow" : "follow",
          topicId: asset.id,
          assetIds: [asset.id],
        }),
      ], [
        excluded ? "Remove exclusion" : "Exclude asset topic",
        command({
          op: excluded ? "include" : "exclude",
          topicId: asset.id,
          assetIds: [asset.id],
        }),
      ])
      break
    }
    case "interests":
      title = "News interests"
      body =
        "Explicit, holdings and inferred reasons. Select to inspect or correct."
      entries.push(
        ...profile.interests.map(item =>
          [
            `${item.origin}: ${item.topicId}`,
            navigate("interest", { topicId: item.topicId }),
          ] as [string, Action]
        ),
      )
      break
    case "interest": {
      const interests = profile.interests.filter(item =>
        item.topicId === page.topicId
      )
      const interest = interests[0]
      if (!interest) {
        body = "Interest no longer present. Refresh settings."
        break
      }
      title = "Why this interest"
      body = interests
        .map(item =>
          `${item.topicId}\n${item.origin}: ${item.reason}\nAssets ${
            item.assetIds.join(", ")
          }\nEvidence ${item.evidenceIds.join(", ") || "none"}\nObserved ${
            new Date(item.lastObservedAt).toISOString()
          }\nExpires ${
            item.expiresAt === null
              ? "never"
              : new Date(item.expiresAt).toISOString()
          }`
        )
        .join("\n")
      const explicit = interests.some(item => item.origin === "explicit")
      entries.push([
        explicit ? "Remove explicit interest" : "Follow explicitly",
        command({
          op: explicit ? "unfollow" : "follow",
          topicId: interest.topicId,
          assetIds: interest.assetIds,
        }),
      ], [
        profile.exclusions.includes(interest.topicId)
          ? "Remove exclusion"
          : "Exclude topic",
        command({
          op: profile.exclusions.includes(interest.topicId)
            ? "include"
            : "exclude",
          topicId: interest.topicId,
          assetIds: interest.assetIds,
        }),
      ])
      break
    }
    case "exclusions":
      title = "Excluded topics"
      body = "Excluded topics are not delivered. Tap to remove an exclusion."
      entries.push(
        ...profile.exclusions.map(topicId =>
          [topicId, command({ op: "include", topicId, assetIds: [] })] as [
            string,
            Action,
          ]
        ),
      )
      break
    case "confirm": {
      const operation = page.operation
      if (!operation) break
      const explanations: Partial<Record<NewsOperation["op"], string>> = {
        enable:
          "Enable cited informational news to your paired private Telegram chat? Holdings and explicit interests scope relevance. This does not enable research inference or trading.",
        inferenceOn:
          "Allow your repeated research activity to infer news interests within verified assets? This is separate from delivery consent. Disabling deletes research evidence and inferred research interests.",
        unsubscribe:
          "Stop news delivery and purge inferred interests and queued news? Explicit preferences remain. Research consent will also be disabled.",
        reset:
          "Delete inferred interests, research evidence and queued news? Explicit watchlist, interests and exclusions remain. Future inference can resume if its consent remains on.",
        unwatch:
          "Remove this watchlist instrument and its asset references from explicit interests? Interests with no remaining assets are removed. Real holdings and exclusions are unchanged. No trade is submitted.",
      }
      title = "News consent"
      body = explanations[operation.op]
        ?? "Confirm this news preference change?"
      const chunks = pages(body, 140)
      if (page.part < chunks.length) {
        return frame(
          page,
          title,
          chunks[page.part]!,
          [["Read next", {
            kind: "page",
            page: { ...page, part: page.part + 1 },
          }], ["NO - return", navigate("home")]],
        )
      }
      return frame(
        page,
        title,
        "NO is first. Scroll to YES and tap. News never authorizes trades.",
        [["NO - return", navigate("home")], [
          "YES - apply",
          command(operation),
        ]],
      )
    }
    case "quiet": {
      const quiet = page.quiet
        ?? { startMinute: 1320, endMinute: 420, utcOffsetMinutes: 0 }
      title = "Quiet hours"
      body = `${
        subscription.quietHours
          ? "Saved quiet hours active"
          : "No saved quiet hours"
      }\nDraft ${clock(quiet.startMinute)} - ${
        clock(quiet.endMinute)
      }\nUTC offset ${quiet.utcOffsetMinutes} minutes. Fixed offset; adjust for DST.`
      const adjust = (field: keyof QuietHours, delta: number): Action =>
        navigate("quiet", {
          quiet: {
            ...quiet,
            [field]: field === "utcOffsetMinutes"
              ? Math.max(
                -840,
                Math.min(840, quiet[field] + delta),
              )
              : (quiet[field] + delta + 1440) % 1440,
          },
        })
      entries.push(
        ["Save quiet hours", command({ op: "quiet", quiet })],
        ["Disable quiet hours", command({ op: "quiet", quiet: null })],
        ["Start +1 hour", adjust("startMinute", 60)],
        ["Start -1 hour", adjust("startMinute", -60)],
        ["Start +1 minute", adjust("startMinute", 1)],
        ["Start -1 minute", adjust("startMinute", -1)],
        ["End +1 hour", adjust("endMinute", 60)],
        ["End -1 hour", adjust("endMinute", -60)],
        ["End +1 minute", adjust("endMinute", 1)],
        ["End -1 minute", adjust("endMinute", -1)],
        ["UTC offset +1 hour", adjust("utcOffsetMinutes", 60)],
        ["UTC offset -1 hour", adjust("utcOffsetMinutes", -60)],
        ["UTC offset +15 minutes", adjust("utcOffsetMinutes", 15)],
        ["UTC offset -15 minutes", adjust("utcOffsetMinutes", -15)],
        ["UTC offset +1 minute", adjust("utcOffsetMinutes", 1)],
        ["UTC offset -1 minute", adjust("utcOffsetMinutes", -1)],
      )
      break
    }
  }
  const chunks = pages(body, 110)
  const controls = entries.slice(page.offset, page.offset + 3)
  if (chunks.length > 1) {
    controls.unshift([`Details ${page.part + 1}/${chunks.length}`, {
      kind: "page",
      page: {
        ...page,
        part: (page.part + 1) % chunks.length,
      },
    }])
  }
  if (page.offset + 3 < entries.length) {
    controls.push(["More", {
      kind: "page",
      page: { ...page, offset: page.offset + 3 },
    }])
  } else if (page.offset) {
    controls.push(["First", { kind: "page", page: { ...page, offset: 0 } }])
  }
  controls.push([
    "Back",
    page.section === "home" ? { kind: "back" } : navigate("home"),
  ])
  return frame(
    page,
    title,
    entries.length || page.section === "home"
      ? chunks[page.part] ?? chunks[0]!
      : `${chunks[page.part] ?? chunks[0]}\nNo entries yet.`.slice(0, 110),
    controls,
  )
}

function frame(
  page: NewsPage,
  title: string,
  body: string,
  controls: readonly [string, Action][],
): NativeView {
  return {
    frame: {
      key: JSON.stringify(page),
      title: title.slice(0, 32),
      body,
      choices: controls.map(([label]) => label.slice(0, 32)),
    },
    actions: controls.map(([, action]) => action),
  }
}

export async function performNewsOperation(
  api: G2Api,
  operation: NewsOperation,
  pairing: (url: string, expiresAt: number) => void,
): Promise<Page> {
  if (operation.op === "why") {
    const why = await Effect.runPromise(api.whyNews(operation.id))
    return {
      kind: "message",
      title: "Why this news",
      text: `${why.reason}\nEvidence ${
        why.evidenceIds.join(", ") || "none"
      }\nCorrection of ${
        why.correctionOf ?? "none"
      }\nRelevance is information, not a trading recommendation.`,
      part: 0,
    }
  }
  if (operation.op === "pair") {
    const challenge = await Effect.runPromise(api.pairNews())
    pairing(challenge.url, challenge.expiresAt)
    return {
      kind: "message",
      title: "Pair Telegram news",
      text:
        "Open the one-time Telegram link in Even App setup. Complete Start in the configured private bot within five minutes. Then refresh native News settings. Pairing alone does NOT opt in to delivery or research inference.",
      part: 0,
    }
  }
  if (operation.op === "reset") {
    await Effect.runPromise(api.resetNewsInference())
  } else if (
    [
      "enable",
      "inferenceOn",
      "inferenceOff",
      "mute",
      "unmute",
      "unsubscribe",
      "quiet",
    ]
      .includes(operation.op)
  ) {
    const current = await Effect.runPromise(api.newsSubscription())
    const update = {
      enabled: current.enabled,
      researchConsent: current.researchConsent,
      mutedUntil: current.mutedUntil,
      quietHours: current.quietHours,
    }
    switch (operation.op) {
      case "enable":
        update.enabled = true
        break
      case "inferenceOn":
        update.researchConsent = true
        break
      case "inferenceOff":
        update.researchConsent = false
        break
      case "unsubscribe":
        update.enabled = false
        update.researchConsent = false
        update.mutedUntil = null
        break
      case "mute":
        update.mutedUntil = Date.now() + 86_400_000
        break
      case "unmute":
        update.mutedUntil = null
        break
      case "quiet":
        update.quietHours = operation.quiet
        break
    }
    await Effect.runPromise(api.updateNewsSubscription(update))
  } else if (operation.op !== "load") {
    const profile = await Effect.runPromise(api.newsProfile())
    const update = explicitNewsPreferences(profile)
    switch (operation.op) {
      case "watch":
        if (!update.watchlist.some(ref => sameRef(ref, operation.instrument))) {
          update.watchlist = [...update.watchlist, {
            venue: operation.instrument.venue,
            id: operation.instrument.id,
          }]
        }
        break
      case "unwatch": {
        const removed = new Set(
          profile
            .assets
            .filter(asset => sameRef(asset.instrument, operation.instrument))
            .map(asset => asset.id),
        )
        update.watchlist = update.watchlist.filter(ref =>
          !sameRef(ref, operation.instrument)
        )
        update.interests = update
          .interests
          .map(interest => ({
            ...interest,
            assetIds: interest.assetIds.filter(id => !removed.has(id)),
          }))
          .filter(interest => interest.assetIds.length > 0)
        break
      }
      case "follow": {
        const known = new Set(profile.assets.map(asset => asset.id))
        if (
          !operation.assetIds.length
          || operation.assetIds.some(id => !known.has(id))
        ) {
          throw new Error(
            "Refresh verified news assets before following this interest",
          )
        }
        update.interests = [
          ...update.interests.filter(item =>
            item.topicId !== operation.topicId
          ),
          {
            topicId: operation.topicId,
            assetIds: operation.assetIds,
            reason: "Explicitly followed on SeeThrough G2",
          },
        ]
        update.exclusions = update.exclusions.filter(topic =>
          topic !== operation.topicId
        )
        break
      }
      case "unfollow":
        update.interests = update.interests.filter(item =>
          item.topicId !== operation.topicId
        )
        break
      case "exclude":
        if (!update.exclusions.includes(operation.topicId)) {
          update.exclusions = [...update.exclusions, operation.topicId]
        }
        break
      case "include":
        update.exclusions = update.exclusions.filter(topic =>
          topic !== operation.topicId
        )
        break
    }
    await Effect.runPromise(api.updateNewsProfile(update))
  }
  const subscription = await Effect.runPromise(api.newsSubscription())
  const profile = await Effect.runPromise(api.newsProfile())
  return {
    kind: "newsSettings",
    data: { subscription, profile },
    section: "home",
    offset: 0,
    part: 0,
  }
}
