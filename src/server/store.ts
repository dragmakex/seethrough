// Owner-only SQLite files and synchronous filesystem layout live at this process boundary.
/** @effect-diagnostics nodeBuiltinImport:skip-file */
/// <reference types="bun" />
import { Database } from "bun:sqlite"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { chmodSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { PlatformError } from "../../packages/contracts/src/errors"
import {
  Alert,
  OperationReceipt,
  Review,
} from "../../packages/contracts/src/platform"
import { encodeJson, parseJson } from "./json"

export const terminal: Readonly<Record<string, true | undefined>> = {
  filled: true,
  canceled: true,
  rejected: true,
}
export const hashOptions = { onExcessProperty: "error" } as const
export interface ProposalRow {
  id: string
  session_id: string
  token_hash: string
  ticket_hash: string
  expires_at: number
  status: string
  review: string
  account_id: string
}
export interface OperationRow {
  id: string
  session_id: string
  proposal_id: string
  idempotency_key: string
  ticket_hash: string
  receipt: string
  terminal: number
  reservation_quantity: string
  reservation_cash: string
  reservation_currency: string
  venue: string
  account_id: string
  instrument_id: string
  side: string
  kind: string
  created_at: number
}

export interface Migration {
  readonly version: number
  readonly sql: string
}
/** Versioned schema history: each entry runs once, in its own transaction, in order. */
export const migrations: ReadonlyArray<Migration> = [
  {
    version: 1,
    sql: `
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS pairing(id INTEGER PRIMARY KEY CHECK(id=1),code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,consumed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS rate_limits(source TEXT NOT NULL,bucket INTEGER NOT NULL,attempts INTEGER NOT NULL,PRIMARY KEY(source,bucket));
    CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),token_hash TEXT NOT NULL,ticket_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL,review TEXT NOT NULL,account_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),proposal_id TEXT NOT NULL UNIQUE REFERENCES proposals(id),idempotency_key TEXT NOT NULL,ticket_hash TEXT NOT NULL,receipt TEXT NOT NULL,terminal INTEGER NOT NULL DEFAULT 0,reservation_quantity TEXT NOT NULL,reservation_cash TEXT NOT NULL,reservation_currency TEXT NOT NULL,venue TEXT NOT NULL,account_id TEXT NOT NULL,instrument_id TEXT NOT NULL,side TEXT NOT NULL,kind TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(session_id,idempotency_key));
    CREATE TABLE IF NOT EXISTS order_events(id INTEGER PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES operations(id),state TEXT NOT NULL,observed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_events(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,reference TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS alerts(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),alert TEXT NOT NULL);
  `,
  },
]

export function createStore(path: string) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  }
  const db = new Database(path, { strict: true, create: true })
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;",
  )
  if (path !== ":memory:") {
    for (const file of [path, `${path}-wal`, `${path}-shm`]) {
      try {
        chmodSync(file, 0o600)
      } catch {
        /* Sidecars may not exist until the first write. */
      }
    }
  }
  db.exec("CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY)")
  const applied = new Set(
    db
      .query<{ version: number }, []>("SELECT version FROM migrations")
      .all()
      .map(row => row.version),
  )
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue
    db.transaction(() => {
      db.exec(migration.sql)
      db.query("INSERT INTO migrations(version) VALUES(?)").run(
        migration.version,
      )
    })()
  }
  const attempt = <A>(f: () => A) =>
    Effect.try({
      try: f,
      catch: error =>
        Schema.is(PlatformError)(error)
          ? error
          : new PlatformError({
            code: "STORAGE",
            message: "Durable state operation failed",
          }),
    })
  const proposal = (id: string) =>
    db.query<ProposalRow, [string]>("SELECT * FROM proposals WHERE id=?").get(
      id,
    )
  const operation = (id: string) =>
    db.query<OperationRow, [string]>("SELECT * FROM operations WHERE id=?").get(
      id,
    )
  const decodeReceipt = (row: OperationRow) =>
    Schema.decodeUnknownSync(OperationReceipt)(
      parseJson(row.receipt),
      hashOptions,
    )
  const decodeReview = (row: ProposalRow) =>
    Schema.decodeUnknownSync(Review)(parseJson(row.review), hashOptions)
  const saveReceipt = (receipt: typeof OperationReceipt.Type) =>
    db.transaction(() => {
      const done = terminal[receipt.state.status] === true
      db.query("UPDATE operations SET receipt=?,terminal=? WHERE id=?").run(
        encodeJson(receipt),
        Number(done),
        receipt.id,
      )
      db
        .query(
          "INSERT INTO order_events(operation_id,state,observed_at) VALUES(?,?,?)",
        )
        .run(receipt.id, encodeJson(receipt.state), receipt.updatedAt)
    })()
  const alerts = (sessionId: string) =>
    db
      .query<{ alert: string }, [string]>(
        "SELECT alert FROM alerts WHERE session_id=?",
      )
      .all(sessionId)
      .map(row =>
        Schema.decodeUnknownSync(Alert)(parseJson(row.alert), hashOptions)
      )
  const alert = (sessionId: string, alertId: string) => {
    const row = db
      .query<{ alert: string }, [string, string]>(
        "SELECT alert FROM alerts WHERE session_id=? AND id=?",
      )
      .get(sessionId, alertId)
    return row === null
      ? null
      : Schema.decodeUnknownSync(Alert)(parseJson(row.alert), hashOptions)
  }
  const recover = () =>
    db.transaction(() => {
      db
        .query("UPDATE proposals SET status='EXPIRED' WHERE status='REVIEW'")
        .run()
      db.exec("DELETE FROM pairing")
      // A committed operation may have been transmitted before the previous process died.
      for (
        const row of db
          .query<OperationRow, []>("SELECT * FROM operations WHERE terminal=0")
          .all()
      ) {
        const receipt = decodeReceipt(row)
        saveReceipt({
          ...receipt,
          state: {
            ...receipt.state,
            status: "unknown",
            reason: "Process restarted; broker reconciliation required",
          },
        })
      }
    })()
  return {
    db,
    attempt,
    proposal,
    operation,
    decodeReceipt,
    decodeReview,
    saveReceipt,
    alerts,
    alert,
    recover,
    close: () => db.close(),
  }
}
export interface TradingStore {
  readonly db: Database
  attempt<A>(f: () => A): Effect.Effect<A, PlatformError>
  proposal(id: string): ProposalRow | null
  operation(id: string): OperationRow | null
  decodeReceipt(row: OperationRow): typeof OperationReceipt.Type
  decodeReview(row: ProposalRow): typeof Review.Type
  saveReceipt(receipt: typeof OperationReceipt.Type): void
  alerts(sessionId: string): typeof Alert.Type[]
  alert(sessionId: string, alertId: string): typeof Alert.Type | null
  recover(): void
  close(): void
}
