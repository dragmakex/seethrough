import { OrderState } from "@heads-up/contracts"
import type { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import { fail } from "./decimal"
import type { IbkrDependencies, JournalEntry, Reservation } from "./types"

const StoredExecution = Schema.Struct({
  orderId: Schema.Number,
  clientId: Schema.Number,
  acctNumber: Schema.String,
  execId: Schema.String,
  shares: Schema.Number,
  price: Schema.Number,
  orderRef: Schema.String,
  permId: Schema.NullOr(Schema.Number),
})
const StoredAction = Schema.Literals(["BUY", "SELL"])
const StoredEntry = Schema.Struct({
  state: OrderState,
  permId: Schema.NullOr(Schema.Number),
  executions: Schema.Array(StoredExecution),
  action: Schema.optional(StoredAction),
})
export const IBKR_STORAGE_SQL = `
CREATE TABLE IF NOT EXISTS ibkr_sequences (
 account_id TEXT NOT NULL, client_id INTEGER NOT NULL, next_id INTEGER NOT NULL,
 PRIMARY KEY(account_id,client_id)
);
CREATE TABLE IF NOT EXISTS ibkr_reservations (
 account_id TEXT NOT NULL, client_id INTEGER NOT NULL, client_order_id TEXT NOT NULL,
 order_id INTEGER NOT NULL, payload_hash TEXT NOT NULL,
 PRIMARY KEY(account_id,client_id,client_order_id), UNIQUE(account_id,client_id,order_id)
);
CREATE TABLE IF NOT EXISTS ibkr_order_journal (
 account_id TEXT NOT NULL, client_id INTEGER NOT NULL, order_id INTEGER NOT NULL, entry TEXT NOT NULL,
 PRIMARY KEY(account_id,client_id,order_id)
);`

/** Uses the application's existing connection. No broker I/O or async callback runs inside a transaction. */
export function createSqliteIbkrStore(
  db: Database,
  binding: { accountId: string; clientId: number },
): Pick<IbkrDependencies, "reserveOrderId" | "journal"> {
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
  )
  db.exec(IBKR_STORAGE_SQL)
  const reserve = db.transaction((request: Reservation) => {
    if (
      request.accountId !== binding.accountId
      || request.clientId !== binding.clientId
    ) throw fail("PERMISSION", "Allocator account/client mismatch", "not_sent")
    const existing = db
      .query<
        { order_id: number; payload_hash: string },
        [string, number, string]
      >("SELECT order_id,payload_hash FROM ibkr_reservations WHERE account_id=? AND client_id=? AND client_order_id=?")
      .get(request.accountId, request.clientId, request.clientOrderId)
    if (existing) {
      if (existing.payload_hash !== request.payloadHash) {
        throw fail(
          "REJECTED",
          "Stable client ID is already bound to different terms",
          "not_sent",
        )
      }
      return { orderId: existing.order_id, fresh: false }
    }
    const sequence = db
      .query<{ next_id: number }, [string, number]>(
        "SELECT next_id FROM ibkr_sequences WHERE account_id=? AND client_id=?",
      )
      .get(request.accountId, request.clientId)
    const id = Math.max(request.minimum, sequence?.next_id ?? 0)
    if (!Number.isSafeInteger(id) || id < 0 || id >= 2_147_483_647) {
      throw fail(
        "REJECTED",
        "Broker ID sequence exhausted or invalid",
        "not_sent",
      )
    }
    db
      .query(
        "INSERT INTO ibkr_sequences(account_id,client_id,next_id) VALUES(?,?,?) ON CONFLICT(account_id,client_id) DO UPDATE SET next_id=excluded.next_id",
      )
      .run(request.accountId, request.clientId, id + 1)
    db
      .query(
        "INSERT INTO ibkr_reservations(account_id,client_id,client_order_id,order_id,payload_hash) VALUES(?,?,?,?,?)",
      )
      .run(
        request.accountId,
        request.clientId,
        request.clientOrderId,
        id,
        request.payloadHash,
      )
    return { orderId: id, fresh: true }
  })
  return {
    // Promise signatures are the injected durable SQLite adapter contract; transactions remain synchronous.
    // @effect-diagnostics-next-line asyncFunction:off
    reserveOrderId: async request => reserve.immediate(request),
    journal: {
      // @effect-diagnostics-next-line asyncFunction:off
      load: async () =>
        db
          .query<{ entry: string }, [string, number]>(
            "SELECT entry FROM ibkr_order_journal WHERE account_id=? AND client_id=? ORDER BY order_id",
          )
          .all(binding.accountId, binding.clientId)
          .map(row => {
            const parsed = Schema.decodeUnknownSync(StoredEntry)(
              JSON.parse(row.entry),
              { onExcessProperty: "error" },
            )
            return {
              state: parsed.state,
              permId: parsed.permId,
              executions: parsed.executions.map(({ permId, ...e }) =>
                permId === null ? e : { ...e, permId }
              ),
              action: parsed.action,
            } satisfies JournalEntry
          }),
      // @effect-diagnostics-next-line asyncFunction:off
      save: async entry => {
        if (
          entry.state.accountId !== binding.accountId
          || entry.state.venue !== "ibkr"
        ) throw fail("PERMISSION", "Journal account mismatch", "unknown")
        const stored = Schema.decodeUnknownSync(StoredEntry)({
          state: entry.state,
          permId: entry.permId,
          executions: entry.executions.map(e => ({
            orderId: e.orderId,
            clientId: e.clientId,
            acctNumber: e.acctNumber,
            execId: e.execId,
            shares: e.shares,
            price: e.price,
            orderRef: e.orderRef,
            permId: e.permId ?? null,
          })),
          action: entry.action,
        }, { onExcessProperty: "error" })
        db
          .query(
            "INSERT INTO ibkr_order_journal(account_id,client_id,order_id,entry) VALUES(?,?,?,?) ON CONFLICT(account_id,client_id,order_id) DO UPDATE SET entry=excluded.entry",
          )
          .run(
            binding.accountId,
            binding.clientId,
            Number(entry.state.venueOrderId),
            JSON.stringify(stored),
          )
      },
    },
  }
}
