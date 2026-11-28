# IBKR PAPER adapter

The adapter uses `@stoqey/ib` **1.6.15**, pinned by the existing package manifest, with the application's Bun runtime (deployment target **Bun 1.4.4**) and Effect **4.0.0-beta.47**. It does not implement the TWS wire protocol or run a Node/Python sidecar. No Gateway build or container digest has been certified in this work: a compatible pair must be established by the supervised PAPER acceptance below.

## Integration API

```ts
import {
  createAdapter,
  createMarketData,
  createSqliteIbkrStore,
} from "@heads-up/connector-ibkr"

const config = {
  host: process.env.IBKR_HOST ?? "127.0.0.1",
  port: Number(process.env.IBKR_PORT ?? "4002"),
  clientId: Number(process.env.IBKR_CLIENT_ID ?? "17"),
  accountId: process.env.IBKR_ACCOUNT ?? "",
  paperVerified: process.env.IBKR_PAPER_VERIFIED === "true",
  readWriteVerified: process.env.IBKR_READ_WRITE_VERIFIED === "true",
  marketDataType: 3 as const,
}
const deps = { ...createSqliteIbkrStore(existingApplicationDb, config) }
const broker = createAdapter(config, deps)
const market = createMarketData(config, deps)
```

Both factories must receive the **same dependency object and configuration** so they share one socket, request queue and teardown. `createAdapter` returns the canonical `BrokerAdapter`; `createMarketData` returns canonical `MarketDataService`. All domain operations are lazy Effects. The vendor/EventEmitter and SQLite seams use Promises; no asynchronous transaction callback or network I/O runs inside a SQLite transaction. The optional `transportFactory(config)` supplies a concrete injected EventEmitter transport for offline tests. Actual `IBApi({host,port,clientId}).connect()` is constructed only when connecting without injection. `now()` is injectable.

`IbkrDependencies` requires `reserveOrderId(reservation)` and `journal:{load,save}`. The supplied `createSqliteIbkrStore(db,{accountId,clientId})` uses the application's existing `bun:sqlite` connection, WAL, FULL synchronization, atomic reservations and append-preserving execution history per order. It creates three connector-owned `ibkr_*` tables via exported `IBKR_STORAGE_SQL`. Do not replace this durable store with an in-memory counter. Never close the application's database before `broker.disconnect()` completes.

A reservation binds account, client, stable client ID and exact payload hash to an ID above `nextValidId` and all observed IDs. An existing reservation is **never resent**, including one with no journal record after a crash. Every possibly transmitted failure is UNKNOWN. Cancel request IDs are also durably reserved; retries reconcile instead of replaying cancellation. Journal facts survive the broker's limited daily execution history. A missing broker order is not proof it was never submitted. Persisted nonterminal states restart as UNKNOWN until genuine broker callbacks reconcile them. Perm IDs and deduplicated execution IDs are retained. Higher suffix execution corrections replace the original execution rather than adding another fill.
Only the application's persisted immutable default-NO review and explicit user tap may call `submit` or `cancel`; an adapter method is not an alternative authorization API. Research, voice, models, cron and Telegram must never receive this write authority. The adapter independently checks exact account/qualified contract, lot/tick/price-dependent market rules, checked number conversion, long-only ownership and outstanding owned-order reservations. Platform policy still owns cross-operation reservations, cash limits, daily approval quotas, approval expiry and startup UNKNOWN gating.

The adapter also reads `reqAllOpenOrders` for the bound account before sell validation and reserves other API clients' working sell quantities without granting control over their orders. External/manual clients can still change holdings after any snapshot; every review explicitly warns that exclusive use of this PAPER account is required. Missing application account configuration does not throw during factory/store construction; `connect` reports typed readiness failure instead.

## Required manual setup

1. Use an opened/funded **IBKR Pro** account with a real PAPER login. Free trial access is not assumed API-equivalent. Check stock and single-leg option trading permissions and market-data subscriptions inherited by paper. An option listing is not proof of trading entitlement.
2. Log in to native IB Gateway first if convenient. Inspect the actual **PAPER** interface and record the exact account privately. Enable socket clients, disable **Read-Only API**, allow only trusted local/private clients, choose a fixed nonzero client ID (default 17), and check API error messages in English. Native paper Gateway normally listens on 4002. Do not reset the broker order-ID sequence.
3. Set `IBKR_ACCOUNT` to that verified account. Set `IBKR_PAPER_VERIFIED=true` and `IBKR_READ_WRITE_VERIFIED=true` **only after** the operator has inspected the real session/settings. Neither a DU prefix nor port 4002 establishes PAPER. False/missing attestations produce typed `AUTH_REQUIRED` while the rest of the application can still serve pairing/readiness. The configured account must appear in `managedAccounts`; no first-account fallback exists.
4. Complete required manual login/2FA on the actual authorized device. Daily restart and weekly reauthentication still exist. Reconnection does not bypass 2FA and never replays orders. Socket retries are bounded (three by default, maximum five, exponential delays capped at four seconds); readiness returns only after the handshake and account/positions/open/completed/execution snapshots complete.
5. Confirm actual contract trading hours and holiday/early-close schedules. On November 27, 2026 the US early close applies; November 28–29 is a weekend. Pending/held/working/canceled broker states are not fills.

Official prerequisites: [API requirements](https://interactivebrokers.com/docs/tws-api/doc/notes-limitations/requirements.md), [API settings](https://interactivebrokers.com/docs/tws-api/doc/api-settings.md), [reauthentication](https://interactivebrokers.com/docs/tws-api/doc/tws-settings/daily-weekly-reauthentication.md), [paper limitations](https://www.ibkrguides.com/clientportal/aboutpapertradingaccounts.htm).

## Ubuntu VPS deployment

`infra/ibkr/compose.yaml` is based on the upstream [gnzsnz/ib-gateway-docker configuration](https://github.com/gnzsnz/ib-gateway-docker/blob/master/docker-compose.yml) and [documented environment/secret/port contract](https://github.com/gnzsnz/ib-gateway-docker#configuration). It requires a real immutable `IBKR_GATEWAY_DIGEST` and explicitly selects `linux/arm64`. There is intentionally **no invented digest, latest tag, or claim of a certified Gateway version**. Inspect the selected IBC release's manifest, ARM64 support, signature, environment names and socket behavior before using it. Upstream warns of an IBC-to-ibcontroller migration; do not carry this IBC configuration onto a migrated image without reviewing its actual contract.

Registry manifest inspection on 2026-11-28 (read-only `ghcr.io` v2 API, no pull): only the `stable` and `latest` tags publish `linux/arm64` manifests; every inspected numbered release from 10.30 through 10.33.1d is **amd64-only**. Observed arm64 sub-manifest digests (immutable, usable with `platform: linux/arm64`):

| Tag      | arm64 manifest digest                                                     | Image version (config label)     | Built (UTC) |
| -------- | ------------------------------------------------------------------------- | -------------------------------- | ----------- |
| `stable` | `sha256:1ce558eaec2bdafa2992fff10d5e6e95d22e9cf6522c42000bc52e65a25fa10d` | 10.50 (OCI revision `811ab817…`) | 2026-11-23  |
| `latest` | `sha256:aa70fc7570eddff8ca72bd1c3ad5b7138d0872c02c176000a7322ff3f8f9ae6a` | 10.53                            | 2026-11-24  |

These are registry observations, not runtime certification: the supervised PAPER session must still verify that the chosen image provides the paper socat 4004 → Gateway loopback 4002 forwarding, `TWS_ACCEPT_INCOMING` behavior and actual Bun socket compatibility before the digest is adopted in the deployment environment.

Supply these server-only values outside version control:

```sh
# Actual verified digest: 64 hex characters after sha256:, not a version tag.
export IBKR_GATEWAY_DIGEST='<operator-selected verified digest>'
export TWS_USERID='<paper login username>'
export IBKR_PASSWORD_FILE='/etc/see-through/secrets/ibkr_password'
docker buildx imagetools inspect "ghcr.io/gnzsnz/ib-gateway@sha256:$IBKR_GATEWAY_DIGEST"
docker compose -f infra/ibkr/compose.yaml up -d
```

Create the password file privately with owner-only directory/file permissions; never put its content on a command line, in a repository file or in application logs. `TWS_USERID`/`TWS_PASSWORD_FILE` are **Gateway login** inputs. `IBKR_ACCOUNT` is an application account binding, not a Gateway login variable. This configuration fixes `TRADING_MODE=paper` and `READ_ONLY_API=no`; no live-mode toggle exists.

The selected IBC image must provide paper socat **container 4004**, forwarding Gateway's container-loopback 4002. The host publishes **127.0.0.1:4002 → container 4004**. The Bun application on the host uses 127.0.0.1:4002; a containerized application joins `see-through-broker` and uses `ib-gateway:4004`. This bridge needs outbound internet for IBKR; it is not an internet-isolated `internal` network. Only trusted application containers may join it. Do not add Gateway to the public reverse proxy or publish API ports on 0.0.0.0. Restrict inbound VPS firewall traffic to required SSH/HTTPS only.

VNC is disabled in the base configuration. If manual GUI interaction is needed, set a separate owner-only `IBKR_VNC_PASSWORD_FILE` and explicitly start with `-f infra/ibkr/compose.yaml -f infra/ibkr/compose.login.yaml`. Reach 127.0.0.1:5900 only over SSH forwarding (`ssh -L 5900:127.0.0.1:5900 <private-host>`). Complete 2FA manually. Recreate without the overlay after maintenance so neither the VNC server nor its port remains enabled. Check private settings-volume permissions and backups as carefully as SQLite/WAL files. `TWS_ACCEPT_INCOMING=manual` intentionally requires the supervised first connection approval. Container restart is bounded to three on-failure retries; failed authentication requires operator intervention.

## Data and lifecycle behavior

- Initial account/position reads await their real end markers and filter the exact configured account. Account-summary field arrival times are preserved conservatively as the snapshot's oldest time; a three-minute broker summary update is not advertised as a live two-second balance. Missing PnL is null, never zero. Portfolio callbacks supply actual unrealized PnL; option average cost is divided by its actual multiplier to express quoted premium units.
- Stock discovery uses `reqMatchingSymbols` then qualified `reqContractDetails`. Exact option search uses `reqSecDefOptParams`, explicit underlying/expiry/strike/right, one unambiguous SMART trading class/multiplier, then exact qualification. Option IDs are genuine conIds, never symbols. Fractional sizes are accepted only against broker-provided minimum/increment metadata; absent size metadata conservatively restricts to whole units. Multipliers and all price/settlement/value currencies come from qualified metadata, never assumed 100/USD.
- Market-data mode comes from each actual `marketDataType` callback: 1 live, 2 frozen, 3 delayed, 4 delayed-frozen (represented as frozen). Requesting delayed does not establish the returned mode. Missing callbacks remain unavailable. Source timestamps are only populated from broker timestamp ticks. Option positions request the metric tick subscription (`100,101`), so entitled greeks surface from real `tickOptionComputation` callbacks; missing entitlement stays null — no price/Greek generation exists. Options normally need underlying and option data subscriptions. Snapshot quotes cancel subscriptions at completion/error/timeout; bounded research metrics use a 1.2-second streaming sample with generic volume/open-interest ticks then cancel.
- Delayed/frozen/unavailable modes cannot authorize market orders. Explicit paper limits carry a warning. Quote currency is qualified premium currency; preview multiplies premium × quantity × actual multiplier. Market estimates are labeled and never stored as actual fill prices.
- Historical reads use `reqHistoricalData(...TRADES,useRTH=true,formatDate=2,keepUpToDate=false)` and the installed 1.6.15 library's actual `historicalData` **finished** marker. Intraday epochs are UTC; daily dates are explicitly labeled exchange session dates, not fabricated exact open times. TRADES is split-adjusted, not dividend-adjusted. At most 240 actual validated bars are returned; truncation is marked partial. Oversized range/interval combinations are rejected, never silently coarsened. No bars are synthesized to fill gaps. Historical API callbacks do not provide a market-data-type callback: history `mode=unavailable` honestly means mode is not established for that dataset, not fake live provenance.
- Stock rankings request real `reqScannerParameters` and a bounded supported scanner, qualify every result, then use genuine entitled metrics. Quote sampling runs in batches of four owned subscriptions with a 250 ms pause between batches to limit Gateway pressure; each batch is fully joined and torn down before the next. Coverage states exact broker location, scan code and limit. The volume ranking is `MOST_ACTIVE`, percentage gain is `TOP_PERC_GAIN`, and only the session window is supported. Option rankings are explicitly limited to at most the requested number of contracts at the lowest listed strikes for one SMART underlying/expiry, call then put. They do **not** claim a whole-chain or all-market top ranking. Missing requested volume/open-interest/change data is typed `NO_DATA`; unsupported universes/windows are typed `UNSUPPORTED`; ambiguous contract matches or multiple SMART trading classes are refused `NO_DATA`, never guessed. No symbol is fixed in production and no rank number is substituted for metric value.
- Scanner, historical, quote, summary, PnL, positions and portfolio subscriptions have owned teardown on success/failure/timeout/disconnect. Unkeyed snapshots are serialized; requests cannot steal each other's end markers. Pacing and entitlement errors are typed; there is no retry loop for writes or historical pacing.

## Offline checks and remaining proof

Most recent scoped verification (2026-11-28, after the regular-trading-hours gate fix, the option-position greeks metric subscription, scanner batch pacing, ambiguity-rejection tests and the shared behavior-contract suite):

| Check                                                                   | Observed result                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run --filter @heads-up/connector-ibkr typecheck`                   | Passed.                                                                                                                                                                                   |
| `bun run --filter @heads-up/connector-ibkr test`                        | 28 passed, 0 failed across 2 files (~1.3 s).                                                                                                                                              |
| Root `bun run typecheck`                                                | Passed with no type errors (non-failing Effect suggestions only).                                                                                                                         |
| Shared behavior contract (`packages/broker-testkit` `behaviorContract`) | Passed from this lane's test entry: acknowledgement ≠ fill, partial-fill/cancel conservation, transport-loss UNKNOWN recovery, pre-send lot and staleness gates, foreign-account refusal. |

Earlier integration-owner compilation and scoped-suite runs used the same commands below; they are offline checks against injected callbacks and real isolated SQLite, not a connection to Gateway.

```sh
bun run --filter @heads-up/connector-ibkr typecheck
bun run --filter @heads-up/connector-ibkr test
```

The tests inject a concrete EventEmitter transport and real isolated in-memory `bun:sqlite` storage; they invoke the shared `verifyOrderState`/`reconcileScenario` contract assertions. Ordinary tests perform no network/broker writes. Fixtures are offline data, not runtime fallback providers or credentialed evidence.

No PAPER credentials, approved human order taps, verified funded-account permissions, selected ARM64 image digest or actual Gateway/Bun session were supplied. Consequently **all credentialed acceptance is outstanding**, including Bun socket/handshake compatibility and reconnect behavior. Missing access is not adapter completion evidence.

For the supervised acceptance session record sanitized evidence privately, never account IDs/passwords/tokens:

1. Actual Bun, package and Gateway versions, immutable image digest and architecture; manual PAPER/read-write verification and successful `nextValidId` + exact managed-account binding.
2. Genuine account/balance/day-PnL/stock/option holdings and independently timestamped snapshots, with entitlement/mode/source-time limitations.
3. Real stock and option quotes, exact conId/expiry/strike/right/trading class/multiplier/currencies, and Greek availability. Genuine scanner universe/metric/coverage and historical bars/session/volume units.
4. A default-NO review followed by the user's explicit approved tap for a stock limit; independent broker open/completed/execution status and stable orderRef/ID/permId. Repeat separately for a permitted long single-leg option limit.
5. A separate approved cancellation of a resting stock and option order; confirmed canceled or actual fill-race status, preserving any partial fills. Held/working is not filled. If the session cannot fill, explicitly record fill proof outstanding.
6. A controlled socket loss after dispatch, bounded reconnect, account resynchronization and genuine reconciliation without resubmission. Verify Gateway-account mismatch disables readiness and history gaps remain UNKNOWN across restart.

Only the offline compilation/test results above have been observed; live integration, fills and Gateway compatibility remain unverified.

## Installed vendor boundary details

The installed library's actual controller emits errors as `(Error, code, reqId)` even though it retains a legacy numeric error overload in its declarations. The boundary normalizes both shapes; offline entitlement tests use the real Error-first shape. Qualified `tradingHours` (regular session) plus the contract's actual timezone determine market-open state for market orders; `liquidHours` is only a fallback when regular hours are unadvertised, and missing/stale schedule metadata stays null and cannot authorize a market order.

Execution averages use the broker's cumulative average when it matches the deduplicated cumulative quantity. Otherwise they are computed only from actual execution quantities/prices, with a maximum 32 decimal places for a repeating weighted average; never from quotes/marks. A correction that invalidates an earlier fully-filled terminal quantity returns to UNKNOWN until broker terminal-state reconciliation. Effect interruption tears down the active owned request immediately, including its subscription and event listeners; shutdown also cancels pending reconnect backoff.
