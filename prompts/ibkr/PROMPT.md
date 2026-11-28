# SeeThrough · IBKR paper

- Native Ohmypi `/loop`. Read root `AGENTS.md`, technical `SPEC.md` §§2/6–10, shared contracts/testkit; event constraints: `EVENT_GUIDELINES.md`. Full acceptance; no custom orchestration.
- Own `packages/connectors/ibkr/**`, `infra/ibkr/**`, `docs/ibkr.md`. Separate checkout; preserve platform/shared contracts/manifests/lockfile during parallel edits.
- Bun + Effect 4 + `@stoqey/ib`; shared typed adapter, scoped sockets/subscriptions, vendor events at boundary. No custom protocol, Node/Python fallback or read-only substitute.
- Real PAPER account binding/permissions; balances/PnL/positions/orders; qualified stocks/ETFs/options, exact conId/expiry/strike/right/multiplier/currencies; honest delayed/frozen/Greek availability and checked decimal conversion.
- Supply genuine bounded scanner/historical reads for the shared research service: `reqScannerParameters`/`reqScannerSubscription`, qualified stocks/options and `reqHistoricalData`; truthful coverage/metrics, bars/units/session/adjustment/data mode, entitlements/pacing and teardown. No synthesized “hot” rankings, prices, bars or option activity/Greeks. Coordinate canonical research schemas with platform after parallel edits; existing broker contract remains intact. Brand/UI authority is solely `brand-kits/` per SPEC §0; this adapter does not invent UI.
- Await `nextValidId`; durable IDs/orderRef, real submit/status/cancel/reconcile, execution dedup/corrections, partial-fill/cancel races, bounded reconnect/account resync. Ack ≠ fill; UNKNOWN never blindly resends.
- Every mutation requires shared immutable default-NO review + explicit user tap. No loop-granted authorization, fake data/fills or secret leaks.
- Native Gateway dev + private pinned Ubuntu VPS deployment; document ports, PAPER/write settings, 2FA/reauthentication. Verify actual Bun handshake/events/lifecycle/reconnect.
- Done: scoped tests/typecheck + shared scenarios; approved stock/option submit/status/resting-cancel evidence and actual supported scanner/history read evidence with coverage/entitlement limits. Closed-market pending ≠ fill. Finish offline work; name access/compatibility blockers honestly.
- Record versions/setup/proof in `docs/ibkr.md`; hand tested adapter to platform. Holdings/underlying metadata feeds read-only news scope; news jobs never mutate brokers. Never edit/merge other task.
