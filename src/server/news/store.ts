import type { Database, SQLQueryBindings } from "bun:sqlite"
import {
  NewsAsset,
  NewsInterest,
  type NewsInterestProfile,
  type NewsSubscription,
  QuietHours,
} from "../../../packages/contracts/src/news-profile"
import { NewsItem } from "../../../packages/contracts/src/telegram"
import { parseJson } from "../json"
import { strictDecode } from "./policy"

export interface NewsMigration {
  readonly version: number
  readonly sql: string
}
/** Versioned news schema history; each entry runs once, in its own transaction, in order. */
export const newsMigrations: ReadonlyArray<NewsMigration> = [{
  version: 1,
  sql: /* sql */ `
CREATE TABLE IF NOT EXISTS news_migrations (version INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS news_subscriptions (
 id TEXT PRIMARY KEY, chat_id TEXT, enabled INTEGER NOT NULL DEFAULT 0,
 research_consent INTEGER NOT NULL DEFAULT 0, consent_version INTEGER NOT NULL DEFAULT 0,
 muted_until INTEGER, quiet_hours TEXT, updated_at INTEGER NOT NULL,
 challenge_hash TEXT, challenge_expires INTEGER, cursor INTEGER NOT NULL DEFAULT 0,
 holdings_verified_at INTEGER, version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS news_assets (
 subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id), asset_id TEXT NOT NULL,
 origin TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(subscription_id,asset_id,origin)
);
CREATE TABLE IF NOT EXISTS news_interests (
 subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id), topic_id TEXT NOT NULL,
 origin TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(subscription_id,topic_id,origin)
);
CREATE TABLE IF NOT EXISTS news_exclusions (
 subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id), topic_id TEXT NOT NULL,
 PRIMARY KEY(subscription_id,topic_id)
);
CREATE TABLE IF NOT EXISTS news_evidence (
 id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id),
 topic_id TEXT NOT NULL, asset_ids TEXT NOT NULL, observed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS news_jobs (
 bucket INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL,
 status TEXT NOT NULL, error_code TEXT, search_calls INTEGER NOT NULL DEFAULT 0, candidates INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS news_items (
 id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id),
 json TEXT NOT NULL, fingerprint TEXT NOT NULL, story_key TEXT NOT NULL, group_key TEXT NOT NULL,
 provider_key TEXT NOT NULL DEFAULT '',
 reason TEXT NOT NULL, evidence_ids TEXT NOT NULL, correction_of TEXT, discovered_at INTEGER NOT NULL,
 UNIQUE(subscription_id,fingerprint)
);
CREATE TABLE IF NOT EXISTS news_sources (
 news_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE CASCADE, source_id TEXT NOT NULL,
 json TEXT NOT NULL, PRIMARY KEY(news_id,source_id)
);
CREATE TABLE IF NOT EXISTS news_reads (
 subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id), news_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL, read_at INTEGER NOT NULL, PRIMARY KEY(subscription_id,news_id,device_id)
);
CREATE TABLE IF NOT EXISTS news_deliveries (
 id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id),
 news_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE CASCADE, chat_id TEXT NOT NULL,
 status TEXT NOT NULL, next_at INTEGER NOT NULL, started_at INTEGER, updated_at INTEGER NOT NULL,
 message_id INTEGER, UNIQUE(subscription_id,news_id)
);
CREATE INDEX IF NOT EXISTS news_delivery_due ON news_deliveries(status,next_at);
CREATE TABLE IF NOT EXISTS news_query_cache (cache_key TEXT PRIMARY KEY,bucket INTEGER NOT NULL,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS news_updates (update_id INTEGER PRIMARY KEY,received_at INTEGER NOT NULL);
`,
}, {
  version: 2,
  sql: /* sql */ `
CREATE UNIQUE INDEX news_subscription_chat ON news_subscriptions(chat_id) WHERE chat_id IS NOT NULL;
ALTER TABLE news_jobs RENAME TO news_jobs_v1;
CREATE TABLE news_jobs (
 subscription_id TEXT NOT NULL REFERENCES news_subscriptions(id), bucket INTEGER NOT NULL,
 owner TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL, error_code TEXT,
 search_calls INTEGER NOT NULL DEFAULT 0, candidates INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(subscription_id,bucket)
);
INSERT OR IGNORE INTO news_subscriptions(id,updated_at)
 SELECT 'owner-news',0 WHERE EXISTS (SELECT 1 FROM news_jobs_v1);
INSERT INTO news_jobs(subscription_id,bucket,owner,expires_at,status,error_code,search_calls,candidates)
 SELECT 'owner-news',bucket,owner,expires_at,status,error_code,search_calls,candidates FROM news_jobs_v1;
DROP TABLE news_jobs_v1;
`,
}]

export type SubscriptionRow = {
  id: string
  chat_id: string | null
  enabled: number
  research_consent: number
  consent_version: number
  muted_until: number | null
  quiet_hours: string | null
  updated_at: number
  challenge_hash: string | null
  challenge_expires: number | null
  cursor: number
  holdings_verified_at: number | null
  version: number
}
export type StoryRow = {
  id: string
  json: string
  reason: string
  evidence_ids: string
  correction_of: string | null
  discovered_at: number
  fingerprint: string
  story_key: string
}
export type DeliveryRow = {
  id: string
  subscription_id: string
  news_id: string
  chat_id: string
  status: string
  next_at: number
  started_at: number | null
  updated_at: number
  message_id: number | null
}
export const subscriptionId = "owner-news"
export const DAY = 86_400_000
export const HOLDINGS_FRESH_MS = 15 * 60_000

/** This wrapper never opens or closes a connection. Transactions contain synchronous SQL only. */
export function createNewsStore(
  db: Database,
  now: () => number,
  scope: string = subscriptionId,
): NewsStore {
  const all = <T>(sql: string, ...params: SQLQueryBindings[]) =>
    db.query<T, SQLQueryBindings[]>(sql).all(...params)
  const get = <T>(sql: string, ...params: SQLQueryBindings[]) =>
    db.query<T, SQLQueryBindings[]>(sql).get(...params)
  const run = (sql: string, ...params: SQLQueryBindings[]) =>
    db.query(sql).run(...params)
  const transaction = <T>(work: () => T) => db.transaction(work)()
  const ensure = () =>
    run(
      "INSERT OR IGNORE INTO news_subscriptions(id,updated_at) VALUES (?,?)",
      scope,
      now(),
    )
  const subscription = (): SubscriptionRow => {
    ensure()
    return get<SubscriptionRow>(
      "SELECT * FROM news_subscriptions WHERE id=?",
      scope,
    )!
  }
  const view = (row = subscription()): NewsSubscription => ({
    id: row.id,
    paired: row.chat_id !== null,
    enabled: row.enabled === 1,
    researchConsent: row.research_consent === 1,
    consentVersion: row.consent_version,
    mutedUntil: row.muted_until,
    quietHours: row.quiet_hours === null
      ? null
      : strictDecode(QuietHours, parseJson(row.quiet_hours)),
    updatedAt: row.updated_at,
  })
  const profile = (purpose: "settings" | "discovery"): NewsInterestProfile => {
    const row = subscription()
    const assets = all<{ json: string }>(
      "SELECT json FROM news_assets WHERE subscription_id=? ORDER BY asset_id",
      row.id,
    )
      .map(x => strictDecode(NewsAsset, parseJson(x.json)))
    const stale = row.holdings_verified_at === null
      || now() - row.holdings_verified_at > HOLDINGS_FRESH_MS
    const explicit = new Set(
      all<{ asset_id: string }>(
        "SELECT asset_id FROM news_assets WHERE subscription_id=? AND origin='watchlist'",
        row.id,
      )
        .map(x => x.asset_id),
    )
    const unique = new Map(
      assets
        .filter(a => purpose === "settings" || !stale || explicit.has(a.id))
        .map(a => [a.id, a]),
    )
    const interests = all<{ json: string }>(
      "SELECT json FROM news_interests WHERE subscription_id=? ORDER BY topic_id,origin",
      row.id,
    )
      .map(x => strictDecode(NewsInterest, parseJson(x.json)))
      .filter(x =>
        (x.expiresAt === null || x.expiresAt > now())
        && (x.origin !== "research" || row.research_consent === 1)
      )
    const exclusions = all<{ topic_id: string }>(
      "SELECT topic_id FROM news_exclusions WHERE subscription_id=? ORDER BY topic_id",
      row.id,
    )
      .map(x => x.topic_id)
    // Editing must preserve excluded explicit preferences; discovery must never use them.
    if (purpose === "settings") {
      interests.sort((a, b) =>
        Number(b.origin === "explicit") - Number(a.origin === "explicit")
      )
    }
    return {
      subscriptionId: row.id,
      version: row.version,
      researchConsent: row.research_consent === 1,
      holdingsVerifiedAt: row.holdings_verified_at,
      holdingsStale: stale,
      assets: [...unique.values()]
        .filter(x => purpose === "settings" || !exclusions.includes(x.id))
        .slice(0, 100),
      watchlist: assets
        .filter(asset => explicit.has(asset.id))
        .filter((asset, index, all) =>
          all.findIndex(other => other.id === asset.id) === index
        )
        .map(asset => asset.instrument),
      interests: interests
        .filter(x =>
          (purpose === "settings" && x.origin === "explicit")
          || (!exclusions.includes(x.topicId) && x
            .assetIds
            .every(id => unique.has(id) && !exclusions.includes(id)))
        )
        .slice(0, 100),
      exclusions,
      updatedAt: row.updated_at,
    }
  }
  const purgeInferredAndQueued = () => {
    run(
      "DELETE FROM news_interests WHERE subscription_id=? AND origin IN ('research','holdings')",
      scope,
    )
    run("DELETE FROM news_evidence WHERE subscription_id=?", scope)
    run(
      "DELETE FROM news_deliveries WHERE subscription_id=? AND status='queued'",
      scope,
    )
  }
  const items = () =>
    all<StoryRow>(
      "SELECT * FROM news_items WHERE subscription_id=? ORDER BY discovered_at DESC LIMIT 100",
      scope,
    )
  const item = (id: string) =>
    get<StoryRow>(
      "SELECT * FROM news_items WHERE id=? AND subscription_id=?",
      id,
      scope,
    )
  const queue = (newsId: string, id: string) => {
    const row = subscription()
    if (row.enabled !== 1 || row.chat_id === null || !item(newsId)) return false
    return run(
      "INSERT OR IGNORE INTO news_deliveries(id,subscription_id,news_id,chat_id,status,next_at,updated_at) VALUES (?,?,?,?,'queued',?,?)",
      id,
      row.id,
      newsId,
      row.chat_id,
      now(),
      now(),
    )
      .changes > 0
  }
  const recover = () => {
    // A send persisted as transmitting may have reached Telegram before the process died.
    run(
      "UPDATE news_deliveries SET status='unknown',updated_at=? WHERE subscription_id=? AND status='transmitting' AND started_at<=?",
      now(),
      scope,
      now() - 40_000,
    )
    run(
      "UPDATE news_jobs SET status='expired' WHERE subscription_id=? AND status='running' AND expires_at<=?",
      scope,
      now(),
    )
  }
  const retain = () =>
    transaction(() => {
      run(
        "DELETE FROM news_query_cache WHERE bucket<?",
        Math.floor(now() / 60_000) - 2,
      )
      run(
        "DELETE FROM news_deliveries WHERE subscription_id=? AND status='queued' AND news_id IN (SELECT id FROM news_items WHERE subscription_id=? AND discovered_at<?)",
        scope,
        scope,
        now() - DAY,
      )
      run("DELETE FROM news_updates WHERE received_at<?", now() - 7 * DAY)
      run(
        "DELETE FROM news_jobs WHERE subscription_id=? AND bucket<?",
        scope,
        Math.floor((now() - 7 * DAY) / 60_000),
      )
      run(
        "DELETE FROM news_evidence WHERE subscription_id=? AND expires_at<=?",
        scope,
        now(),
      )
      run(
        "DELETE FROM news_deliveries WHERE subscription_id=? AND updated_at<? AND status IN ('sent','rejected')",
        scope,
        now() - 30 * DAY,
      )
      run(
        "DELETE FROM news_items WHERE subscription_id=? AND discovered_at<? AND id NOT IN (SELECT news_id FROM news_deliveries WHERE subscription_id=? AND status IN ('queued','transmitting','unknown'))",
        scope,
        now() - 30 * DAY,
        scope,
      )
    })
  const readItems = (): NewsItem[] =>
    items().map(x => strictDecode(NewsItem, parseJson(x.json)))
  return {
    subscriptionId: scope,
    all,
    get,
    run,
    transaction,
    subscription,
    view,
    profile,
    purgeInferredAndQueued,
    items,
    item,
    queue,
    recover,
    retain,
    readItems,
  }
}
export interface NewsStore {
  readonly subscriptionId: string
  all<T>(sql: string, ...params: SQLQueryBindings[]): T[]
  get<T>(sql: string, ...params: SQLQueryBindings[]): T | null
  run(
    sql: string,
    ...params: SQLQueryBindings[]
  ): { changes: number; lastInsertRowid: number | bigint }
  transaction<T>(work: () => T): T
  subscription(): SubscriptionRow
  view(row?: SubscriptionRow): NewsSubscription
  profile(purpose: "settings" | "discovery"): NewsInterestProfile
  purgeInferredAndQueued(): void
  items(): StoryRow[]
  item(id: string): StoryRow | null
  queue(newsId: string, id: string): boolean
  recover(): void
  retain(): void
  readItems(): NewsItem[]
}
