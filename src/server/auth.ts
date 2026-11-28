import * as Effect from "effect/Effect"
import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto"
import { PlatformError } from "../../packages/contracts/src/errors"
import type { TradingStore } from "./store"

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex")
export const secretMatches = (value: string, expected: string) => {
  const left = Buffer.from(digest(value)), right = Buffer.from(digest(expected))
  return timingSafeEqual(left, right)
}
export interface Session {
  id: string
  expiresAt: number
}
export interface Authentication {
  issuePairing(): Effect.Effect<
    { code: string; expiresAt: number },
    PlatformError
  >
  pair(
    code: string,
    source: string,
  ): Effect.Effect<{ token: string }, PlatformError>
  authenticate(token: string): Effect.Effect<Session, PlatformError>
  authorize(sessionId: string): Effect.Effect<void, PlatformError>
  revoke(sessionId: string): Effect.Effect<void, PlatformError>
}
export function createAuthentication(
  store: TradingStore,
  now: () => number,
  id: () => string,
): Authentication {
  const issuePairing = () =>
    store.attempt(() => {
      const code = randomInt(0, 1_000_000).toString().padStart(6, "0"),
        expiresAt = now() + 300_000
      store
        .db
        .query(
          "INSERT OR REPLACE INTO pairing(id,code_hash,expires_at,consumed) VALUES(1,?,?,0)",
        )
        .run(digest(code), expiresAt)
      return { code, expiresAt }
    })
  const pair = (code: string, source: string) =>
    Effect.gen(function*() {
      const result = yield* store.attempt(() =>
        store.db.transaction(() => {
          const bucket = Math.floor(now() / 600_000),
            sourceHash = digest(source)
          const previous = store
            .db
            .query<{ attempts: number }, [string, number]>(
              "SELECT attempts FROM rate_limits WHERE source=? AND bucket=?",
            )
            .get(sourceHash, bucket)
          if ((previous?.attempts ?? 0) >= 5) return null
          store
            .db
            .query(
              "INSERT INTO rate_limits(source,bucket,attempts) VALUES(?,?,1) ON CONFLICT(source,bucket) DO UPDATE SET attempts=attempts+1",
            )
            .run(sourceHash, bucket)
          store.db.query("DELETE FROM rate_limits WHERE bucket<?").run(
            bucket - 1,
          )
          const pairing = store
            .db
            .query<
              { code_hash: string; expires_at: number; consumed: number },
              []
            >("SELECT * FROM pairing WHERE id=1")
            .get()
          if (
            !pairing || pairing.consumed || pairing
                .expires_at <= now() || !secretMatches(
                digest(code),
                pairing.code_hash,
              )
          ) return null
          store.db.query("UPDATE pairing SET consumed=1 WHERE id=1").run()
          const token = randomBytes(32).toString("base64url")
          store
            .db
            .query(
              "INSERT INTO sessions(id,token_hash,created_at,expires_at) VALUES(?,?,?,?)",
            )
            .run(id(), digest(token), now(), now() + 86_400_000)
          return { token }
        })()
      )
      if (!result) {
        return yield* Effect.fail(
          new PlatformError({
            code: "AUTH_REQUIRED",
            message:
              "Pairing code unavailable, expired or attempt limit reached",
          }),
        )
      }
      return result
    })
  const authenticate = (token: string) =>
    Effect.gen(function*() {
      if (token.length < 32 || token.length > 128) {
        return yield* Effect.fail(
          new PlatformError({
            code: "AUTH_REQUIRED",
            message: "Session authentication required",
          }),
        )
      }
      const row = yield* store.attempt(() =>
        store
          .db
          .query<{ id: string; expires_at: number }, [string, number]>(
            "SELECT id,expires_at FROM sessions WHERE token_hash=? AND revoked=0 AND expires_at>?",
          )
          .get(digest(token), now())
      )
      if (!row) {
        return yield* Effect.fail(
          new PlatformError({
            code: "AUTH_REQUIRED",
            message: "Session expired or revoked; pair again",
          }),
        )
      }
      return { id: row.id, expiresAt: row.expires_at }
    })
  const authorize = (sessionId: string) =>
    Effect.gen(function*() {
      const row = yield* store.attempt(() =>
        store
          .db
          .query<{ id: string }, [string, number]>(
            "SELECT id FROM sessions WHERE id=? AND revoked=0 AND expires_at>?",
          )
          .get(sessionId, now())
      )
      if (!row) {
        return yield* Effect.fail(
          new PlatformError({
            code: "AUTH_REQUIRED",
            message: "Session expired or revoked",
          }),
        )
      }
    })
  return {
    issuePairing,
    pair,
    authenticate,
    authorize,
    revoke: (sessionId) =>
      store.attempt(() => {
        store.db.query("UPDATE sessions SET revoked=1 WHERE id=?").run(
          sessionId,
        )
      }),
  }
}
