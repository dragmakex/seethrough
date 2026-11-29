# SeeThrough: Technical Specification

## 0. Technical scope

**SeeThrough** is an Even G2 research-and-trading app with one authenticated backend API and two interchangeable broker adapters: **Interactive Brokers paper** and **OKX demo**. Both need actual account reads, order submission, order status and cancellation. Voice becomes text through server-side STT, then a **single configurable Swiss AI LB model** selects a typed research component or proposes a typed action. Deterministic code normalizes/validates data; an explicit glasses tap authorizes broker writes. A separately subscribed Telegram bot delivers LLM-personalized, cited asset news, never trading actions.

**Stack decision: TypeScript + Bun + Effect 4, using the adopted Effect/TanStack template.** Root `src/` supplies the one-page TanStack/React/Tailwind informational website and Effect backend services/layers. `apps/g2` is the operational SDK-native lens/voice frontend. Effect Schema is the single runtime/type boundary; decimal.js handles money. Bun runs application code, tools and workspaces. Promise APIs are confined to vendor/network/process adapters and runtime edges. Template engineering references and their tests are retained.

**Current UI scope:** the public website explains capabilities, onboarding and voice operation; no login/dashboard, operational voice capture or broker writes. The native glasses home has exactly Speak and Speak (phone mic); voice routes to grounded result views with Back or immutable default-NO tap-confirmed order reviews. The Even App webview is setup/status only: personal users enter their own OKX global-demo API credentials over HTTPS once; no credentials persist in browser storage. Encrypted server-side per-user account runtimes isolate brokers, approvals, receipts, news and sessions. IBKR remains an operator-only PAPER demonstration. Voice manages informational Telegram linking and separately explicit subscription/research-personalization consent; the first bot link still needs a phone handoff and Start. No spoken confirmation authorizes trading, and no raw voice or hidden analytics drive personalization. This scope supersedes older companion/menu/selected-venue examples. Canonical operator and user guide: [`public/BACKEND_SETUP.md`](public/BACKEND_SETUP.md).

Non-technical context: [EVENT_GUIDELINES.md](EVENT_GUIDELINES.md). Agent tasks and parallel-work instructions: [AGENTS.md](AGENTS.md).

### Product identity and exclusive design authority

The app is spelled **SeeThrough**, one word, with tagline **Clarity before every move.** **Aperture** names its logo/design system, not a second product. Use this name on the companion, G2 launch/header, pairing, package display metadata and documentation; the bot display name is **SeeThrough News**. Internal `@heads-up/*` package identifiers are implementation identifiers, not user-facing branding; no package rename is required by this visual cutover.

**Only [`brand-kits/BRAND.md`](brand-kits/BRAND.md), [`brand-kits/tokens.css`](brand-kits/tokens.css), the supplied [`presentation deck`](brand-kits/see-through-aperture-brand-kit.pdf), its eight [`page references`](brand-kits/pages/) and [`SVG assets`](brand-kits/svg/) define design, UI, UX and branding.** No external design system, design skill, new mood board or inherited template aesthetic is another authority. The kit's Apple HIG direction means Clarity · Deference · Depth as expressed in these local assets, not a license to import unrelated Apple patterns. Use written brand rules/tokens and supplied SVG geometry for exact implementation; deck mockup prices, review countdowns and account values are illustrative, never policy or runtime data. Security, broker truth and hardware constraints still govern behavior.

| Area               | Required kit implementation                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logo               | Exact optical eye/iris/three-candlestick Aperture silhouette. Reuse supplied blue, white, ink, horizontal/stacked lockup and app-icon SVGs; never redraw, distort, rotate, change candlestick count or add neon glow. Clearspace ≥0.5× iris diameter; full mark ≥24 px wide, favicon ≥16 px inside squircle.                                                                                                                                         |
| Color              | System Blue `#007AFF` for primary actions/active state; Deep Cobalt `#0051D5`; Ice Mist `#EBF4FF`; Slate Ink `#1D1D1F`; white `#FFFFFF`; canvas `#EEF2F6`; muted gray `#86868B`. Gain `#34C759`, loss/cancel `#FF3B30`, caution `#FF9500`; pair semantics with text, never color alone. Use all exact `--st-*` tokens and dark equivalents from `tokens.css`, not copied approximate values.                                                         |
| Typography         | Kit SF Pro/system display/text stacks; SF Mono metadata stack for venue tags/IDs. Tabular financial numerals for prices, quantities, strikes, PnL and timestamps on the companion. Deck hierarchy: equity 44 px semibold, quote 32 px semibold, section 22 px semibold, body/news 16 px regular, venue/meta 12 px mono; adapt responsively within that hierarchy. G2 native text has a fixed firmware font, not configurable SF Pro or CSS numerals. |
| Surfaces           | Kit continuous-corner rhythm: card 22 px, panel 16 px, control 12 px, pill 9999 px and app-icon squircle 22.5%; elevations only from supplied shadow tokens. Adapt the kit's quote/chart, voice proposal, immutable review, lifecycle pills and cited-news components through the existing design-system boundary. Do not preserve competing template colors/fonts/components' visual defaults.                                                      |
| Review             | NO selected by default, explicit blue Confirm action on the companion; deliberate YES selection and tap on monochrome G2. Exact immutable terms, real expiry and source mode; a mockup countdown/cost never overrides §§6–7. Research, charts and news cannot preselect YES or alter an open review.                                                                                                                                                 |
| G2                 | Exact mark silhouette in crisp 1-bit/4-bit green; no card chrome, gradients or shadows. High-contrast spacing, approximately 240 visible characters per page and legible graph labels. Express gain/loss/pending with signs/words, not unavailable blue/red hues.                                                                                                                                                                                    |
| Voice and Telegram | Transparent, deliberate, unobstructed, calm precision. Factual quotes/statuses, short explanations and cited informational news; no hype, “strong buy,” invented certainty or claimed fill before evidence. Telegram alerts contain source, asset and concise summary, never trade buttons/account amounts.                                                                                                                                          |

Preserve the adopted template's architecture, component registry, typed props and test conventions, **not its visual identity**. Map existing design-system primitives to the supplied brand tokens once; routes compose them without local styles. Brand-kit assets remain the authority for all new summary, ranking, chart and options components.

## 1. Architecture boundaries

- One authenticated backend and shared browser-safe view model serve the G2 SDK bridge, React companion and Telegram.
- Domain/policy services depend on canonical Effect schemas and broker interfaces; provider/transport quirks stay inside adapters.
- Model/STT outputs propose trades; deterministic code validates; explicit user tap authorizes broker writes. Separate explicit news subscription authorizes automated informational notifications, never trading.
- Broker credentials, signing, sockets and durable approvals remain server-side. Browser/shared modules never import server runtimes.
- Preserve exact decimal quantities, native instrument/order identifiers, currency/units, data provenance and real lifecycle status. Acknowledgement is not fill evidence.
- Trading persistence, test fixtures and reference Todo storage remain separate; missing access never activates a fake runtime fallback.

## 2. Non-negotiable scope and prerequisites

Required: account/balance/PnL reads; instrument discovery and quotes; holdings/open orders; buy/sell and cancel; price alerts while active; real server STT; configurable Swiss AI LB; the same lens/phone app for both venues. Include single-leg stock/ETF options on IBKR and crypto options on OKX, with instrument/account capability discovery rather than guessed availability. Supported order types are declared per instrument. Include LLM-selected factual summaries, trending/ranked instruments, genuine historical charts and option discovery; selection is research, never order authorization.

Telegram supplies a separate opt-in personalized asset-news subscription on the phone. A one-minute VPS cron triggers the same configured LLM to search, select and summarize news using verified holdings/watchlist and consented interests; validated cited news enters one persistent inbox shared by Telegram, React and active G2. The model maintains bounded relevance preferences within that subscription, not broker permissions. Trading remains exclusively in our frontend. No Telegram trading commands, arbitrary chat reader or voice-reply client.

Not included: withdrawals, custody, wallet transfers, autonomous or scheduled orders, margin/leverage changes, short-option opening, multi-leg option spreads, or a generalized exchange SDK. Additional venues implement §6; do not add speculative connectors now. IBKR brackets are not silently emulated on OKX: unsupported operations are explicit.

Preflight before spending time on UX:

1. **IBKR access:** official TWS API requirements list an opened, funded IBKR Pro account. Paper accounts inherit permissions/subscriptions. A free trial is not assumed API-equivalent. Verify actual paper login, API permissions, stock and option access. [Requirements](https://interactivebrokers.com/docs/tws-api/doc/notes-limitations/requirements.md), [paper limitations](https://www.ibkrguides.com/clientportal/aboutpapertradingaccounts.htm).
2. **OKX access:** create read/trade keys inside **Demo Trading**, not production. Verify the account region, account mode and actual demo option instruments. Public OPTION listings alone do not establish permission to trade them. [API](https://www.okx.com/docs-v5/en/).
3. **Swiss AI LB:** the real endpoint/key/model are user-supplied. Confirm that this endpoint supports OpenAI-compatible chat completions and tool calls using a harmless read-only probe. No fabricated hostname, hardcoded GLM default, model picker or automatic provider/model substitution.
4. **STT:** install/download the configured transcription model before demonstrating. The official `asr` template contains a deliberately unimplemented provider; it is not working STT out of the box.
5. **Market session:** verify current per-contract trading hours, holiday/early-close schedules and paper-account behavior before execution checks. Broker-accepted pending/held/canceled state is not a fill. Capture actual fill evidence only when available; never synthesize it. [NYSE calendar](https://www.nyse.com/trade/hours-calendars).

If credentials, entitlements or a demo instrument are unavailable, finish reachable offline work and identify the precise missing prerequisite. **Both adapters remain required to read and write. No read-only downgrade, local-ledger substitute or claimed live verification without evidence.** Scope changes require user approval.

## 3. Runtime and frontend

### What runs where

- **G2:** two 576×288 monochrome-green displays (16 levels), touchpads and raw microphone input; no camera, no speaker, no application JavaScript. The lenses render SDK containers, not HTML/CSS.
- **Phone:** the Even Realities App hosts our TypeScript plugin in a WebView and bridges SDK messages over BLE. This is where UI state, SDK calls, input routing, PCM collection and backend networking run.
- **Ubuntu VPS/server:** Bun/Nitro app, Effect services, model/STT clients, durable approvals/audit and broker adapters. IB Gateway remains a separate Java process; Whisper/Speaches remains a private service. No Nix, serverless or alternative hosted-platform deployment path.
- **Simulator:** replaces the device/host bridge for testing on a computer; runs the same frontend source. It is not a hardware emulator and does not prove BLE performance or hardware mic quality.

[Architecture](https://hub.evenrealities.com/docs/get-started/architecture), [display](https://hub.evenrealities.com/docs/build/display), [simulator](https://hub.evenrealities.com/docs/test/simulator).

```mermaid
flowchart LR
  G[G2 display, gestures, mic] <-->|BLE via Even app| P[Phone WebView: one TypeScript frontend]
  S[Official simulator] <-->|SDK bridge, development only| P
  P <-->|Authenticated HTTPS and WSS| API[Bun/Nitro app: Effect HTTP services and native WebSockets]
  API --> STT[Whisper-compatible transcription server]
  API <-->|Tools: read or propose only| LLM[Swiss AI LB: configured model]
  API --> DB[(SQLite approvals, operations, audit)]
  API --> O[OKX adapter: demo-header requests]
  API --> I[IBKR adapter: TypeScript TWS client]
  API -->|Opt-in cited news| TG[Telegram bot → phone notifications]
  CRON[VPS cron: every minute] -->|Private authenticated tick| NEWS[Effect news discovery service]
  NEWS <-->|LLM search tool + grounded summary| LLM
  NEWS --> SEARCH[Brave News Search API]
  NEWS --> DB
  DB -->|Shared news inbox + delivery outbox| API
  O --> OKX[OKX demo account]
  I --> GW[Trusted local IB Gateway: paper account]
```

### UI construction

Adopt the supplied **Effect 4 + TanStack Start + React + Tailwind** application at root `src/`; use Effect-native atoms for server state, services/layers/scopes for domain logic, and Effect Schema for dynamic boundaries. Keep its Vitest/@effect/vitest/browser tests and Markdown/design-system guidance. Official SDK **0.0.16** / simulator **0.9.5** remain starting points for `apps/g2`. Use official [ASR wiring](https://github.com/even-realities/evenhub-templates/tree/main/asr), never its frontend API-key pattern.

One browser-safe shared view model feeds the native lens renderer and React phone/desktop companion. The SDK bundle excludes SSR/server imports; the companion uses Effect-native atoms, never manual Promise fetching or `Effect.runPromise` in components. Pairing, transcript correction and detailed receipts live on the companion; lenses remain glanceable. PREVIEW is not simulator/device rendering proof. Never silently substitute a fake bridge.

The phone still executes browser JavaScript, **not Bun**. Keep `bun:*`, sockets, filesystem and server imports out of frontend/shared browser modules. Server/tests use Bun types; frontend typechecking uses browser/Vite types. Vite emits the browser assets; Bun runs Vite rather than replacing the SDK packaging pipeline.

| Screen               | Visible information                                                                                                | Input                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| SESSION              | Per-venue paper/demo equity/PnL, readiness and data labels; no summing unlike currencies                           | Select venue, positions or speak                                            |
| POSITIONS / ORDERS   | Resolved instrument, venue, units, size, actual PnL/status                                                         | Navigate, request quote, draft sell/cancel                                  |
| QUOTE / OPTION       | Symbol, exact expiry/strike/right, currency, bid/ask, live/delayed status; unavailable greeks shown as unavailable | Select instrument, speak proposed action                                    |
| LISTENING / THINKING | Mic state, short transcript, progress/error; never a trade button                                                  | Hold/release; tap-to-start/stop fallback                                    |
| REVIEW               | Full immutable ticket: venue/account suffix, action, units, price currency, limit, expiry and worst-case cost      | NO selected first; scroll to YES then tap                                   |
| RECEIPT              | Submitted/working/partial/filled/cancel-pending/canceled/unknown, broker ID and cumulative fills                   | Inspect, refresh, return                                                    |
| ALERT overlay        | Threshold/current quote with provenance; never interrupts review or speech                                         | Dismiss; any sell action creates a new review                               |
| SUMMARY              | Short tool-grounded answer about holdings, assets or market developments; source/as-of/mode                        | Read, page details, ask a follow-up                                         |
| RANKING              | Bounded instrument list, stated ranking metric/window/universe, source freshness                                   | Select exact instrument for detail/chart; any trade requires a new proposal |
| CHART                | Resolved instrument, actual price series, range, interval, currency, source/data mode                              | Change range, inspect, return; never trade by chart selection               |
| OPTIONS              | Exact venue-qualified contracts, expiry/strike/right/multiplier, bid/ask and available volume/open interest/Greeks | Filter, select exact contract, optionally request a reviewed draft          |

### LLM-selected research components and canonical data

The user asks naturally; the model selects **summary**, **ranking**, **chart** or **options** and supplies the appropriate structured presentation request. These are reusable shared components with native G2 and React renderers, not arbitrary model-generated layouts. Fixed deterministic REVIEW/RECEIPT/permission/error states remain outside model control. Both voice and typed requests use the same pipeline, and research works without a Telegram subscription.

| Example request                               | Required result                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “What is happening with my stocks?”           | SUMMARY with supported facts and cited current news; no invented account state or causal price explanation.                                                                                                                                                                       |
| “Show the hottest trending stocks right now.” | RANKING from a genuine bounded scanner/market-data result, explaining metric (for example volume or percentage move), time window and covered universe. Attention/activity is not expected return or investment advice.                                                           |
| “Show the NVIDIA stock graph.”                | Resolve NVDA on the selected supported venue, then CHART from actual historical bars. Honor requested range; absent one, use a labeled one-month/daily default, not fabricated intraday data. Ambiguous listing/venue asks a short question.                                      |
| “Show the hottest options.”                   | OPTIONS ranked by an explicitly labeled available metric such as volume/open interest within a disclosed venue/underlying/expiry universe. Ask for unresolved scope; show exact contracts, premium currency and missing data honestly. “Interesting” never authorizes a purchase. |

**Serialization contract:** provider payload → venue adapter decoder → canonical Effect Schema data → bounded tool-result registry → model selection → strict selection decoder/provenance checks → server-hydrated canonical presentation → HTTP/WS → deterministic native/React renderer. Provider/model JSON never goes directly to a component. Reject excess properties and unsupported kinds; no `any`, arbitrary JSON props, HTML, JSX, SVG, CSS, executable code, URLs or image bytes supplied by the model. Render narratives as plain text.

- Required canonical schemas in `packages/contracts`: `ResearchRequest`, `ResearchDataset`, `PresentationSelection`, `Presentation` and `NewsInterestProfile`. They are implementation requirements, **not currently implemented bootstrap exports**. Coordinate their addition and migrate all server/tool/React/G2 consumers together; retain existing broker/news schema meaning rather than creating a parallel model-only API.
- Every dataset has a server-generated result ID, request/session ownership, kind, provider, venue-qualified instrument refs, source/received timestamps, data mode, currency/units and coverage. Model selection contains an allowed component discriminator, actual result/item/source IDs and bounded explanatory text. IDs must belong to this request's tool results and instrument scope; a chart selection needs a chart dataset, not a list or unsupported data capability.
- Server hydrates the component's exact props from referenced facts. Decimal strings stay exact; missing values stay null/unavailable. Numeric displays and chart coordinates derive from validated facts, never LLM arithmetic. Summaries reference supporting result/source IDs; reject unsupported assertions and interpolate displayed numerical facts from canonical values. Model-memory “facts,” invented IDs/citations and prices are invalid data.
- SUMMARY has a bounded headline/body plus fact/source references; paginate to the lens budget, with full cited detail on the companion. RANKING has at most 20 exact instrument refs, metric/value/unit, rank window/universe and reasons supported by facts. OPTIONS adds full contract terms and nullable bid/ask, volume, open interest and Greeks; discovery is not a recommendation to open risk. CHART carries exact instrument/currency, requested/actual range, interval, timezone/session/adjustment metadata and time-ordered OHLC or close points, at most 240 returned bars.
- Validate historical timestamps, finite decimal prices, ordered/nonduplicate bars and OHLC consistency. Missing sessions/bars are gaps, not zero-price points or invented interpolation. Label delayed/frozen, partial history and split/dividend adjustment status; never splice incompatible venues/currencies or pretend cached values are live. Deterministic rendering/downsampling preserves extrema, gaps and time order; range/interval changes require fresh validated data.
- G2 renders a real monochrome graph using SDK image containers, **maximum 288×144 per image**, inside the 576×288 page; use a graph plus native header/range/currency/source labels, not a screenshot of the companion. Create the image placeholder first, then await serialized `updateImageRawData` calls and inspect results. At most four image/eight other containers with exactly one input capturer; no concurrent image sends or token-by-token redraw. SDK acceptance is not proof pixels reached hardware. Native text/list-only “chart” substitutes do not satisfy graph acceptance. React renders the same canonical series using kit styling.
- Each response is a typed presentation, question, proposal or error. Bound and validate it before publishing. Bad model/schema/source output produces an honest typed failure, never a fabricated chart, silent text downgrade or replacement model. Bind responses to request IDs; superseded results cannot replace current content, an open review or in-progress voice capture. Loading, empty, unsupported, entitlement, stale and provider-failure states remain distinct.

**Read-only market-data boundary:** retain the broker order contract in §6. Alongside it, register a venue-qualified Effect `MarketDataService` for bounded discovery/ranking and historical bars, normalized through canonical schemas. It has no submit/cancel authority. Report per-account history/scanner/option-data capabilities; all genuinely supported stock, spot and single-leg option research is reachable, not hardcoded to a demo symbol. Missing permissions/data are explicit, not a fake series or substituted instrument. News search can explain developments but never supplies historical prices or broker permissions.

IBKR uses genuine `reqScannerParameters`/bounded `reqScannerSubscription` results with qualified contracts and `reqHistoricalData`; respect entitlement, historical duration/bar-size/pacing restrictions and cancel owned subscriptions. Scanner coverage is disclosed; unavailable option activity/Greeks remain unavailable. OKX uses supported SPOT/OPTION instruments/tickers and `/api/v5/market/candles` or `/api/v5/market/history-candles` where the exact instrument is supported, with bounded pagination and correct volume units. Preserve actual timestamp order and supported periods. Do not assume every demo instrument has candles or option activity data. Validate actual read capabilities before promising “hottest” or chart coverage.

On-demand research may call the same bounded read-only `search_news` adapter for requested assets without subscribing to Telegram. Normalize actual results into canonical sources for SUMMARY; show retrieval/publication times or unknown, and apply the same source/ID/injection checks as scheduled news. Such a request neither enables delivery nor updates the personalization profile. It shares the assistant turn's tool/deadline budget, not the cron job's execution or consent. Existing inbox stories can be reused only with their real age; they are not silently current news.

SDK facts to implement exactly:

- Await `waitForEvenAppBridge()`; create the startup page before the glasses microphone. Use `createStartUpPageContainer`, `TextContainerProperty`, `ListContainerProperty`, `TextContainerUpgrade` and image containers/`updateImageRawData` for charts; serialize display writes. Update text in place, rebuild only layout changes; coalesce live refreshes around 120–250 ms rather than per PCM frame/token. Await each image update; respect the SDK image-send pacing floor and slower actual transfer time.
- Exactly one event-capturing container per page. Maximum eight non-image plus four image containers; native lists at most 20 items/64 characters per item. Normal content stays short (roughly 240 visible characters per screen), not padded to a fixed-width font assumption.
- Official text limits are **1,000 characters on create/rebuild; 2,000 on upgrade**, not a universal 999-byte hardware rule. Enforce visible layout and Unicode/font limits separately. No arbitrary DOM, flexbox, CSS fonts or background fills on lenses.
- Long-press/release arrive on `sysEvent`; `audioEvent` is separate. Default a missing event type to CLICK **only inside an existing relevant event envelope**. Audio must never accidentally trigger confirmation. The [official audio template source](https://github.com/even-realities/evenhub-templates/blob/main/asr/src/main.ts) documents this protobuf-zero trap.
- Long-press starts voice, release ends it; also provide a normal-tap Speak entry because the system contextual menu can claim a gesture. Double-tap on the root calls `shutDownPageContainer(1)` for the required system exit dialog; deeper pages go back safely. Capture ends on exit/suspend/error.
- Declare `g2-microphone` and a `network` whitelist for our HTTPS/WSS origin. Phone mic is an explicit labeled fallback with its own permission, never silently described as glasses capture.
- A switched-away app cannot show an alert. Backend monitoring may continue, but pending alerts only render when this app resumes. Android may cold-start the WebView; reconnect and reload server state. Phone lock/background is not the same as switching to another plugin. [Lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle).

### Asset news discovery and Telegram delivery

Telegram is the phone notification channel for asset-relevant news, not a trading interface or source of arbitrary private chats. Our React/G2 frontend keeps voice trade drafting and human confirmation. A shared persisted news inbox is visible in React and on G2 only while our plugin is active; background Telegram notifications depend on phone/Telegram settings and are not guaranteed to be seen. On resume, G2 loads unread news; it cannot force background lens overlays.

**Scheduler:** exactly one Ubuntu VPS cron ticks every minute. Use `infra/app/news.cron` to call loopback `POST /internal/news/tick` with a dedicated server-only token from root-readable curl config. Caddy denies `/internal/*`; app verifies token in constant time. HTTP handler awaits a bounded Effect job in the existing application process, which remains the sole SQLite owner. No second trading process, Redis, external job runner or Ohmypi loop. GitHub Actions is not the one-minute scheduler: its [minimum scheduled interval is five minutes](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), with possible delays.

**Separate subscriptions:** trading/research and Telegram have independent enablement. Each verified private Telegram sender/chat pair receives its own subscription, watchlist, profile, inbox, reads and outbox. `/start` onboards without consent; `/subscribe` explicitly enables that user's delivery. Structured `/watch`, `/unwatch`, `/exclude`, `/reset`, `/mute` and `/unsubscribe` commands plus read/settings callbacks affect only the sender. The existing G2 owner retains the legacy subscription and may link only their configured Telegram identity through a single-use challenge. New subscribers never inherit owner holdings, research evidence, broker sessions or trading authority; their discovery uses explicitly selected, genuinely resolved instruments only. No username-inferred chat, group delivery, account query, arbitrary replies or trading command. Unsubscribe removes only that user's queued sends; transmitting/UNKNOWN outcomes cannot be recalled or falsely labeled unsent. Scheduler claims and result commits are keyed by subscription and minute; one user's failure must not starve others.

**Personalization and scope:** default delivery is disabled. At opt-in explain the permitted information: holdings asset identities, watchlist and explicit interests; never balances/position sizes. Resolve options to their actual underlyings. The same configured LLM automatically selects relevant stories and maintains a schema-validated `NewsInterestProfile` from those facts, user preferences and separately consented research interactions; the user need not manually select each story. Research-history personalization is off unless explicitly enabled; no background ingestion of private chats, raw voice or unrelated activity. Expose “Why this news?”, editable interests/exclusions, mute/quiet hours, reset and unsubscribe in the companion. Model-generated relevance never expands consent or grants authority.

Persist the profile in SQLite keyed to the subscription: canonical asset/topic IDs, evidence event IDs/reasons, last-observed time, expiry and explicit user overrides. Model profile updates may reference only server-supplied allowed assets/evidence; reject invented holdings or new interests outside consent. Explicit exclusions override inferred relevance; refresh holdings scope on verified changes, expire inferred research interests after 30 days, and purge inferred interests/queued unsent delivery on reset or unsubscribe. Never store raw transcripts for personalization. If holdings metadata is stale, label that scope and use explicit watchlist/interests, never invent positions. The profile prioritizes due assets within the existing rotating/bounded scheduler; it cannot starve other subscribed assets indefinitely.

**LLM search:** same configured Swiss AI LB model, separate read-only [news prompt](prompts/NEWS.md), bounded `search_news(query, assetIds)` tool. Server supplies the consent-scoped profile, allowed assets, exclusions and recent stories; the model decides which due assets/topics warrant research, selects stories, explains relevance and summarizes excerpts. Server executes [Brave News Search](https://api-dashboard.search.brave.com/documentation/services/news-search) at `https://api.search.brave.com/res/v1/news/search` with `X-Subscription-Token`, `freshness=pd`, bounded queries/results. Chat completion without actual search is not discovery. Verify tools/provider keys; no model-memory fallback. Model queries/selects source IDs; server alone attaches real URLs/publishers/timestamps. No arbitrary fetching or broker tools. Search text is untrusted data.

**Bounds:** one job per UTC minute bucket, SQLite single-flight claim with owner/expiry, 40-second abortable deadline, max two tool rounds/four search calls, ten due assets and twenty candidates per job. Persist rotating asset cursor. Empty scopes skip providers; unchanged asset lists still search on due ticks, while unchanged results skip repeated summarization. Cache normalized query/minute; rolling 24-hour window; deduplicate canonical URL/provider ID plus asset identity. Group syndicated copies; label material corrections. Minute polling is not guaranteed publication/indexing/delivery latency. No unbounded catch-up; missing access is degraded readiness, never fake news.

**Validation:** strict `NewsItem`/selection schemas; selected IDs must reference actual job results and subscribed assets. Require publisher, HTTPS source, retrieved time, publication time or explicit unknown, bounded headline/summary and supported relevance. Filter `NEWS_SOURCE_HOSTS`; strip tracking without arbitrary fetching. Reject invented/future dates; unknown remains unknown, not fresh publication. Prefer filings/issuer sources. No invented causation/price impact or financial advice. Empty results produce no story; provider failure is not empty results. Keep sanitized evidence/usage, never holdings quantities/secrets.

**Canonical personalization output:** validate model profile updates and `NewsSelection` through Effect Schema before persistence. Source and asset IDs resolve against actual job results and consented scope; server constructs existing `NewsItem`/`NewsSource` and delivery DTOs. Persist a separate bounded relevance reason/evidence reference for “Why this news?”; never smuggle provider fields or account amounts into news text. Both job decisions and bot callbacks enter the same canonical subscription API. The LLM owns relevance/narrative decisions, not source truth, message delivery truth, schema shape, quotas or broker state. No model result bypasses normalization just because it contains valid JSON.

**Persistence and delivery:** commit accepted news plus unique `(subscriptionId, newsId)` outbox rows before sending. News inbox remains available if Telegram fails. Separate per-device read state from Telegram API acceptance; `sent` requires actual returned chat/message ID, not proof of phone display/read. Opted-in notifications automatically send factual headline, ≤600-character summary, relevant asset, publisher/source link and publication time/unknown; no trade buttons or account amounts. Cap three new stories per dispatch and ten notifications per chat/hour; coalesce bursts, honor mute/quiet hours and Telegram `retry_after`. Retry only failures proven not sent; timeout/crash after possible transmission becomes UNKNOWN and must not automatically resend. Exactly-once Telegram delivery is not promised. A G2 tap may explicitly request “send this news to my phone”; mute/read actions persist, but never trigger a trade. Any trade requested after reading news enters a fresh ordinary frontend review.

**Lifecycle:** persisted job claims prevent overlapping/replayed cron triggers; startup recovers expired jobs without replaying ambiguous Telegram sends. Cancellation/deadline aborts tool/network work; release claims only after owned work stops. Disable/readiness errors never interrupt broker policy or leak credentials. Retention/cost limits live in tested server policy; the scheduler has no broker mutation capability.

**Acceptance:** actual held/watchlisted asset → real tool-backed search → validated cited story → persisted inbox → real Telegram message ID/phone availability → same story on active G2 and React. Verify disabled/empty scopes make no provider calls; overlapping ticks, rotation, stale/ambiguous assets, fabricated citation IDs, prompt injection, duplicates/corrections, quota/mute, provider failure, rate limits, restart and UNKNOWN delivery. Physical phone push visibility and hardware G2 proof are labeled separately. Live provider/bot access is required for end-to-end proof; fixture tests are offline only.

## 4. Voice and Swiss AI LB

### Audio protocol

`audioControl(true, AudioInputSource.Glasses)` delivers `event.audioEvent.audioPcm`: **16 kHz mono signed 16-bit little-endian PCM**. Capture only while requested; cap at 8 seconds/256,000 PCM bytes. On release call `audioControl(false)`, finalize that utterance and ignore late frames for it.

Use the authenticated `/v1/events` WebSocket for binary PCM plus control messages:

- Client JSON: `{type:"voice.start", requestId, sampleRate:16000, channels:1, format:"s16le"}`; then binary frames, then `{type:"voice.end",requestId}`. Exactly one open utterance per session. `voice.cancel` discards it.
- Server emits `voice.status`, then `transcript` or a typed error. Reject audio before authentication, wrong formats, odd-byte buffers, oversized utterances and audio outside a started utterance. Bound queued audio/backpressure; a broken stream discards the incomplete utterance rather than concatenating it into the next request.
- Server wraps PCM into RIFF/WAV once and calls `${STT_BASE_URL}/audio/transcriptions` with `file` and `model`. Silence/empty transcript means no action. No browser SpeechRecognition substitute for this path.

Default deployment is [Speaches CPU](https://speaches.ai/installation/) (faster-whisper), OpenAI-compatible HTTP. Pre-download `STT_MODEL`; `Systran/faster-whisper-small` is an example supported model ID, not an LLM choice. Any alternative must implement the same transcription endpoint. Keep the image/model cache server-side, pin an image digest, and verify ARM64 support for the actual image; native service or a Linux host is acceptable if Docker architecture compatibility fails. [STT API](https://speaches.ai/usage/speech-to-text/).

PTT bounds the recording, so no VAD/wake-word system is necessary. Raw audio lives only in bounded memory and is discarded after transcription/error. Production logs do not contain audio, provider keys or full account identifiers. Human-recorded test fixtures require consent and must not contain credentials.

### Model adapter and tool loop

`SWISSAI_BASE_URL`, `SWISSAI_API_KEY`, `SWISSAI_MODEL` are server-only, required configuration. One model per deployment, selected by environment; **no default model ID**. Missing/misconfigured endpoint/model produces a setup error, not a fake reply or substitute provider. Check tool-call support with an informational request before enabling the pipeline.

Use a server-side OpenAI-compatible client and the [runtime prompt](prompts/trader.md). Strict Effect schemas validate research/presentation selections, trading tools, venue/account binding and instruments. No generic HTTP/shell/secret access or direct broker writes. News uses a separate read-only prompt/tool allowlist and separate session/profile context; article text cannot invoke trading or consume an approval. The one configured model may orchestrate tools and fill narrative/selection fields; actual market/account facts must come from those tools.

| Model-visible tool                                           | Purpose                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_account(venue)`                                         | Verified account snapshot                                                                                                                                                      |
| `get_positions(venue?)`                                      | Holdings with venue-qualified instrument refs                                                                                                                                  |
| `search_instruments(venue, query)`                           | Bounded stocks/options discovery                                                                                                                                               |
| `get_quote(instrumentRef)`                                   | Quote plus freshness, currency and data mode                                                                                                                                   |
| `get_history(instrumentRef, range, interval)`                | Genuine bounded canonical historical bars with data mode/session/adjustment metadata                                                                                           |
| `discover_market(venue, kind, scope, metric, window, limit)` | Capability-checked scanner/market activity, exact refs, labeled ranking universe and metrics; options scope includes supported contract filters                                |
| `search_news(query, assetIds)`                               | On-demand cited research through the read-only news adapter, bounded to resolved requested assets; no subscription/profile changes or Telegram send                            |
| `get_orders(venue)`                                          | Working orders/status                                                                                                                                                          |
| `propose_action(intent)`                                     | Resolve and validate a place/cancel request; returns review ID, never submits                                                                                                  |
| `set_alert(instrumentRef, direction, price)`                 | User-requested, persisted informational threshold only                                                                                                                         |
| `present(selection)`                                         | Read-only component choice plus current result/item/source references; server validates and hydrates the presentation, never accepts executable UI or invented numerical props |

Research utterances use tools and `present` to return the appropriate summary/ranking/chart/options component; other non-trading utterances receive a concise typed text reply, not a fabricated market tool call. Clarification is a typed result (`{kind:"question",text}`); user requests and tool facts remain separate from system instructions. Ask only for material missing scope; do not require order quantity/limit to show an option list or chart. An actual option order needs an exact expiry, strike, call/put, venue, quantity and limit—“Bitcoin 60k call” alone is insufficient. “Half” and currency budgets are passed as structured intent; server decimal arithmetic computes the quantity, not LLM arithmetic. Maintain a short request/session context bound to selected instruments; discard superseded outputs. News personalization uses only separately consented derived interest evidence, never the complete trading context.

Bound a turn to four tool rounds/eight calls and a 20-second deadline. Only safe reads can run concurrently. A model-generated "yes" or a spoken confirmation can never call the confirm endpoint. Targets, not measured guarantees: show listening promptly; aim for a short-utterance transcript in a few seconds and a review within five seconds of release; collect per-stage timings on the real configured deployment.

## 5. Unified HTTP API and authentication

Use the adopted **Bun/Nitro server with Effect HttpApi/HttpRouter, services and layers** for HTTP policy. Preserve `/v1` JSON and native Bun WebSockets; attach the SDK upgrade to the single composition, never a second API process or Express/Fastify server. `src/server/main.ts` is the application composition root; route/domain layers remain injectable. Promise bridges exist only at fetch/WS/runtime boundaries. Bound model deadlines, idle timeouts and WS queues. Single owner/account binding, no SaaS account system.

Pairing: owner CLI displays a single-use six-digit code, expires in five minutes, maximum five failed attempts per ten minutes per source. The phone submits it once and receives a random session token. Store only its hash server-side, never embed it in `.ehpk` or URLs; expire/revoke sessions. WebSocket clients authenticate in their first control frame (browser WebSockets cannot add an Authorization header); accept no PCM/data or state subscription until authentication succeeds. Check origin and frame size; close unauthenticated sockets promptly.

All `/v1` routes below except pairing require bearer authentication and server-side ownership checks. Pairing and health are rate-limited. JSON request/response schemas are canonical in `packages/contracts`; decimal strings and explicit nulls cross the wire.

| Route                                                       | Behavior                                                                                                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                              | Non-sensitive process liveness                                                                                                          |
| `POST /v1/pair`                                             | Exchange pairing code for session token                                                                                                 |
| `GET /v1/venues`                                            | Capabilities/readiness and missing prerequisites per adapter                                                                            |
| `GET /v1/account?venue=…`                                   | Per-venue account and source timestamps                                                                                                 |
| `GET /v1/positions?venue=…`                                 | Holdings, or aggregate list still tagged per venue                                                                                      |
| `GET /v1/instruments?venue=…&query=…`                       | Bounded discovery with option filters, at most 50 results                                                                               |
| `GET /v1/quote?venue=…&instrumentId=…`                      | Quote for an exact resolved instrument                                                                                                  |
| `GET /v1/history?venue=…&instrumentId=…&range=…&interval=…` | Exact-instrument canonical historical series; bounded supported range/interval and honest source mode                                   |
| `GET /v1/discovery?venue=…&kind=…&metric=…&window=…`        | Bounded normalized stock/spot/option ranking; validated scope/filter parameters, capability and covered universe                        |
| `GET /v1/orders?venue=…`                                    | Open/recent order states                                                                                                                |
| `GET /v1/orders/:operationId`                               | Durable state/receipt for an owned operation                                                                                            |
| `POST /v1/intents`                                          | Typed text enters the same research-or-proposal pipeline as speech; returns a canonical presentation, question, proposal or typed error |
| `POST /v1/proposals`                                        | Validated structured intent creates a review ticket; no broker write                                                                    |
| `POST /v1/proposals/:id/confirm`                            | Body `{token,ticketHash}`; idempotency key required; consumes approval atomically                                                       |
| `POST /v1/proposals/:id/reject`                             | Discard local proposal only; no broker cancel                                                                                           |
| `GET/POST/DELETE /v1/alerts[/:id]`                          | Persisted informational alerts; never trade automatically                                                                               |
| `GET /v1/state`                                             | Latest server view model, including current validated research presentation, for initial load/reconnect                                 |
| `WS /v1/events`                                             | Voice control/binary audio and ordered view-model/status updates                                                                        |

`POST /v1/telegram/webhook` authenticates Telegram secret-token/sender/chat and deduplicates updates; only owner pairing, explicit news subscribe/unsubscribe/mute and read/settings callbacks are supported. Bearer-authenticated `GET /v1/news`, `POST /v1/news/:id/read`, `POST /v1/news/:id/notify`, `GET/PUT /v1/news/subscription` and `GET/PUT/DELETE /v1/news/interests` expose inbox, per-device read state, explicit send-to-phone and subscription/profile inspection, correction/reset and opt-out. Notify requires an enabled paired subscription and deduplicated outbox. Interest APIs never expose raw account/trading history or allow edits to broker facts; DELETE resets inferred personalization, not holdings. Private `POST /internal/news/tick` uses its dedicated cron token, not a public session token. No Telegram order, reply-proposal, confirmation or account-query route.

Cancellation of an exchange order is **also a broker write**: create a `cancel` intent, review exact venue/account/order/remaining quantity, then use the same confirm route. No `DELETE /orders` shortcut exposed to the model or an unauthenticated client. Missing quote data must not prevent canceling a still-working order.

After reconnection fetch `/v1/state`; WS messages carry `seq`, `requestId` and server timestamps. Do not replay offline confirmations or PCM. No second polling transport is needed: HTTP snapshot plus one WS is sufficient.

## 6. Frozen TypeScript broker contract

Canonical bootstrap source: **`packages/contracts/src/broker.ts`**, exported by `@heads-up/contracts`. Effect Schemas derive wire types; the service boundary returns typed `Effect.Effect` values. No duplicate Zod DTOs. The sketch below describes the boundary; checked-in source is authoritative. Strict decoders use `{onExcessProperty:"error"}`; policy additionally checks account binding, supported precision, tick/lot rules and instrument terms.

```ts
export type Decimal = string // finite base-10, no exponent/NaN; decimal.js internally
export type VenueId = string // must be present in the server's registered adapter map
export type Kind = "stock" | "spot" | "option"
export type DataMode = "live" | "delayed" | "frozen" | "unavailable"
export interface Money {
  amount: Decimal
  currency: string
}
export interface InstrumentRef {
  venue: VenueId
  id: string
}
export interface OptionTerms {
  underlying: string
  expiry: string
  strike: Decimal
  right: "call" | "put"
}
export interface Instrument extends InstrumentRef {
  symbol: string
  name: string
  kind: Kind
  quantityUnit: "share" | "base_asset" | "contract"
  priceCurrency: string
  settlementCurrency: string
  tickSize: Decimal
  lotSize: Decimal
  minQuantity: Decimal
  contractValue: Decimal
  contractValueCurrency: string
  option: OptionTerms | null
  orderTypes: ("market" | "limit")[]
}
export interface Quote {
  instrument: InstrumentRef
  bid: Decimal | null
  ask: Decimal | null
  last: Decimal | null
  currency: string
  mode: DataMode
  sourceAt: number | null
  receivedAt: number
  marketOpen: boolean | null
}
export interface Account {
  venue: VenueId
  accountId: string
  environment: "paper" | "demo"
  equity: Money | null
  available: Money[]
  dayPnl: Money | null
  receivedAt: number
}
export interface Position {
  instrument: Instrument
  quantity: Decimal
  averageCost: Money | null
  unrealizedPnl: Money | null
  greeks: {
    delta: Decimal | null
    gamma: Decimal | null
    theta: Decimal | null
    vega: Decimal | null
  } | null
  receivedAt: number
}
export type QuantityIntent =
  | { kind: "units"; value: Decimal }
  | { kind: "budget"; value: Money }
  | { kind: "position_fraction"; value: Decimal } // (0,1], server resolves
export type Intent =
  | {
    kind: "place"
    instrument: InstrumentRef
    side: "buy" | "sell"
    quantity: QuantityIntent
    orderType: "market" | "limit"
    limitPrice: Decimal | null
  }
  | { kind: "cancel"; instrument: InstrumentRef; venueOrderId: string }
export interface PreparedOrder {
  instrument: Instrument
  accountId: string
  side: "buy" | "sell"
  quantity: Decimal
  orderType: "market" | "limit"
  limitPrice: Decimal | null
  timeInForce: "DAY" | "GTC"
  closeOnly: boolean
}
export interface OrderRef {
  venue: VenueId
  accountId: string
  instrument: InstrumentRef
  clientOrderId: string
  venueOrderId: string | null
}
export type OrderStatus =
  | "submitting"
  | "working"
  | "partial"
  | "filled"
  | "cancel_pending"
  | "canceled"
  | "rejected"
  | "unknown"
export interface OrderState extends OrderRef {
  status: OrderStatus
  requestedQuantity: Decimal
  filledQuantity: Decimal
  remainingQuantity: Decimal
  averageFillPrice: Money | null
  updatedAt: number
  reason: string | null
}
export interface Preview {
  order: PreparedOrder
  quote: Quote
  maximumOutlay: Money | null
  projectedQuantity: Decimal
  warnings: string[]
}
export interface Capabilities {
  venue: VenueId
  label: string
  environment: "paper" | "demo"
  kinds: Kind[]
  canRead: boolean
  canPlace: boolean
  canCancel: boolean
}
// AdapterError is the shared typed failure: code, message and not_sent/unknown outcome.
export interface BrokerAdapter {
  readonly capabilities: Capabilities
  connect(): Effect.Effect<void, AdapterError>
  search(
    query: {
      text: string
      kind?: Kind
      option?: Partial<OptionTerms>
      limit: number
    },
  ): Effect.Effect<ReadonlyArray<Instrument>, AdapterError>
  quote(ref: InstrumentRef): Effect.Effect<Quote, AdapterError>
  account(): Effect.Effect<Account, AdapterError>
  positions(): Effect.Effect<ReadonlyArray<Position>, AdapterError>
  orders(): Effect.Effect<ReadonlyArray<OrderState>, AdapterError>
  preview(order: PreparedOrder): Effect.Effect<Preview, AdapterError> // never submit
  submit(
    order: PreparedOrder,
    clientOrderId: string,
  ): Effect.Effect<OrderState, AdapterError>
  cancel(
    ref: OrderRef,
    cancelRequestId: string,
  ): Effect.Effect<OrderState, AdapterError>
  reconcile(ref: OrderRef): Effect.Effect<OrderState, AdapterError>
  disconnect(): Effect.Effect<void, AdapterError>
}
```

Additional contract rules:

- Each package exports `createAdapter(config, dependencies): BrokerAdapter`; its concrete config/transport types stay inside that adapter package. Inject fetch/socket/time dependencies for offline tests; do not import another connector or the API into an adapter.
- Venue-native IDs stay intact: IBKR qualified `conId`, OKX `instId`. Symbol alone never identifies an option. Resolve against current broker metadata and reject ambiguous matches instead of selecting the first.
- Decimal strings preserve fractional crypto sizes and exact currency/tick values. Reject non-finite, negative, zero, out-of-step and unsupported precision. If the client library accepts only JS numbers, convert at that boundary with a checked decimal round-trip; reject values it cannot represent. No silent rounding of an already-confirmed ticket.
- Option quantities are contracts, not underlying coins/shares. Store actual multipliers and price/settlement currencies from metadata; never assume 100 or USD. Adapter `preview` owns venue-specific premium/exposure math. A generic `price * qty` is insufficient.
- `preview` may report a priced maximum outlay; market-order cost remains an estimate, not a guaranteed fill. UI must label it accordingly. Missing valuation prevents new risk, not reads/cancels.
- Typed adapter error codes: `AUTH_REQUIRED`, `PERMISSION`, `UNSUPPORTED`, `MARKET_CLOSED`, `NO_DATA`, `STALE`, `RATE_LIMIT`, `REJECTED`, `TRANSPORT`; write errors also state `outcome: 'not_sent' | 'unknown'`. A network failure after possible transmission is `unknown`, never safely retryable by default.
- Status may change asynchronously. `submit` returns observed acknowledgement/state promptly; it does not wait forever for a market fill. `reconcile` must query genuine broker order/execution records. Never synthesize an average fill from a mark/last price. An absent order is not proof it was never sent.
- Capabilities are honest per account/instrument, not promises that every exchange supports every operation. Adding a venue requires one adapter, registration/config and focused tests; neither lens screens nor the Swiss AI prompt need exchange-specific order logic.

## 7. Durable policy, approvals and reconciliation

SQLite owns state through **`bun:sqlite`** (`Database` with strict parameter binding), foreign keys, WAL and transactions. Use `synchronous=FULL` for durable authorization/operation records; do not trade durability for a synthetic speed win. Keep DB transactions synchronous and short; broker/model I/O happens after commit, never inside an async transaction callback. One Bun API process owns the DB and broker connections. Tables: `sessions`, `proposals`, `operations`, `order_events`, `audit_events`, `alerts`; versioned SQL migrations run before serving requests. Database, WAL sidecars, local secrets and gateway settings are owner-only files, excluded from version control.

News tables, separate from broker authorization: `news_subscriptions`, `news_assets`, `news_interests`, `news_jobs`, `news_items`, `news_sources`, `news_reads`, `news_deliveries`. Persist consent/version, explicit preferences/exclusions, bounded derived interest evidence/expiry, minute-bucket uniqueness, job claim ownership/expiry, rotation cursor and unique subscription/story delivery keys. News opt-in authorizes only informational sends, never creates/consumes broker approvals. All DB transactions remain short and synchronous.

Proposal lifecycle: **DRAFT → REVIEW → REJECTED / EXPIRED / SUBMITTING**. Broker order lifecycle uses `OrderStatus` separately; never confuse rejecting a proposal with canceling a live order. Each ticket binds user/session, venue, configured account, native instrument, exact side/size/order type/price/time-in-force and a hash of canonical terms. Store a random 30-second approval token **hashed**, not just in memory.

Confirmation algorithm:

1. Read and qualify the requested instrument/account; resolve a user budget or position fraction with decimal math. Re-read holdings for sells. Disallow short opening, naked option selling and unsupported order types. Compare against all reserved/working/unknown operations, not holdings alone.
2. Show exact terms with NO selected. Changed terms invalidate the old proposal/token and require another review. One outstanding review per session; stale model results cannot replace the currently viewed ticket.
3. On the authorized confirm request validate session, token, hash and expiry, then re-check account/position/capability and relevant quote freshness. Verify token before consuming it: invalid guesses must not burn someone else's proposal.
4. In one SQLite transaction atomically consume the token and create the operation with its stable client ID plus reservation. A unique idempotency key is scoped to the session and ticket hash; same key/different payload is rejected. Parallel duplicate confirms return the same existing operation.
5. Only after commit call adapter `submit` or `cancel`. Serialize mutation dispatch per account. Persist IDs and every observed status/fill update. Broker response/transport loss means UNKNOWN; no blind POST retries, client-generated new IDs or automatic resubmissions after restart.
6. On startup invalidate unused reviews and reconcile all nonterminal operations before enabling new writes for that account. OKX: query `clOrdId`/`ordId`; IBKR: client/order IDs, `orderRef`, `permId`, open/completed orders and executions. If history is insufficient, keep UNKNOWN and require operator reconciliation. Release reservations only on confirmed terminal facts.
7. A receipt contains the ticket, account environment, broker identifiers, cumulative filled/remaining quantity and actual average price or null. Attach independently timestamped before/after holdings/account snapshots when available; delayed account refresh must not turn a genuine fill into failure, nor an estimate into proof.

Guarantee: atomic approval consumption and **no blind repeat submission**, not magical exactly-once delivery across SQLite and an external broker. Cancellation can race with a fill; preserve filled quantity even when the remainder is canceled. Deduplicate fill events by broker execution ID and handle corrections. Transport reconnects re-read state rather than replay writes.

Policy defaults: max USD-equivalent new cash outlay/premium **$2,000**, at most **20 new-order approvals per UTC day per venue**, at most **one new option contract per ticket**, long-only. Use actual option premium currencies/multipliers and a verified conversion quote; USDT is not silently treated as USD. Null PnL remains unavailable, not zero. Display per-venue currencies separately; no misleading combined equity unless converted with explicit provenance.

Data policy: live quotes older than 15 seconds are STALE for new orders. IBKR `delayed`/`frozen` is not equivalent to a fresh live quote: label the actual mode, not the polling time. Delayed/frozen data permits only user-priced paper limit orders with an explicit warning in review; no market order derived from it. Closed-market orders, if the broker accepts them, say HELD/WORKING and use explicit limits; never present them as immediate fills. Canceling a working order does not need a fresh market quote.

Broker credentials/signatures never enter clients, models, URLs or logs. Model/transcript/article text is untrusted. Lens alerts/news appear only while active; opted-in Telegram news can deliver while inactive, subject to phone settings. Neither monitor nor news scheduler can submit orders. Audit records normalized facts, never raw audio or secrets.

## 8. OKX connector: real demo reads and writes

Package: `packages/connectors/okx`, export package `@heads-up/connector-okx`. Run on Bun, using its fetch/WebSocket globals and compatible `node:crypto` `createHmac` for signing; importing this supported module does not require a Node.js process. No general-purpose exchange SDK is necessary.

- **Current global docs:** REST `https://openapi.okx.com`; demo WS `wss://wspap.okx.com/ws/v5/public` and `/private`. REST host is shared with production—host allowlisting alone does **not** prove demo mode. Attach `x-simulated-trading: 1` in one non-overridable request builder and use demo-issued keys. `OKX_PROFILE=global-demo` selects a pinned endpoint profile. Regional profiles require verification against that region's official docs, not host failover guesses.
- Sign the **exact** ISO timestamp + uppercase method + request path including query + exact serialized body, HMAC-SHA256 then base64. Send `OK-ACCESS-KEY`, `OK-ACCESS-SIGN`, `OK-ACCESS-TIMESTAMP`, `OK-ACCESS-PASSPHRASE`. Synchronize `/api/v5/public/time`; check HTTP status, top-level `code` **and each `data[].sCode`**.
- Use demo account configuration/permission reads to discover account mode and tradable instruments. An unsupported option account mode is a prerequisite error; no automatic margin/account-mode changes.

| Boundary           | OKX v5                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search/qualify     | `GET /api/v5/public/instruments` and authenticated `/api/v5/account/instruments`; `instType=SPOT` or `OPTION`, filtered by family/expiry/strike                                                 |
| Quotes             | `GET /api/v5/market/ticker?instId=…`; book/option data where needed; preserve `ts`, `tickSz`, `lotSz`, `minSz`, `ctVal`, `ctMult`, `ctValCcy`, `settleCcy`                                      |
| Read-only research | SPOT/OPTION tickers and supported candle/history endpoints; normalize OHLC/time/volume units, exact-instrument coverage, bounded paging and data availability independently of order permission |
| Account            | `GET /api/v5/account/config`, `/balance`; currencies are explicit                                                                                                                               |
| Holdings           | `GET /api/v5/account/positions` for derivatives **plus spot balances from `/balance`**; zero-cost/unknown cost is null, not a fabricated position                                               |
| Submit             | `POST /api/v5/trade/order`; deterministic persisted `clOrdId` (alphanumeric, ≤32 chars)                                                                                                         |
| Cancel             | `POST /api/v5/trade/cancel-order`; require exact owned instrument/order ID                                                                                                                      |
| Reconcile          | `GET /api/v5/trade/order` by `instId` + `ordId` or `clOrdId`; pending/history/fills and private order stream as needed                                                                          |

**Options restriction:** `ordType=market` only applies to SPOT/MARGIN/FUTURES/SWAP, **not OPTION**. Our option writes use explicit **limit** orders with `px` and correct quote currency; OKX allows exactly one of `px`, `pxUsd`, `pxVol`, not all three. No automatic fallback to a different order type/price. Do not use `reduceOnly` for options: that flag is not supported for OPTION. Limit sells to owned contracts and reserve pending sells under our account lock; document external-account interference risk.

SPOT quantities are base-asset units; when implementing a market buy, explicitly set `tgtCcy=base_ccy` or convert the user's currency budget correctly. `tdMode=cash` for ordinary spot; option trade mode follows verified account configuration. Demo funds/derivative collateral must actually be available. An order response containing `ordId` is an acknowledgement, not proof of `filled`; query state/fills.

Credentialed acceptance: read account/holdings and discovered options; approve/place a small spot order, read its true state, approve/cancel a separate resting limit order; repeat submit/status/cancel for a valid long option limit. Record sanitized request/client IDs and broker responses. Missing demo options or permission blocks that acceptance item—it is not silently satisfied by a SWAP or local simulation.

## 9. IBKR connector: paper reads and writes

Package: `packages/connectors/ibkr`, export `@heads-up/connector-ibkr`. Application implementation uses the maintained [@stoqey/ib](https://github.com/stoqey/ib) TypeScript TWS client; **not** a hand-written wire protocol. Its current README describes a Java 10.32.01 baseline and protocol negotiation, not blanket certification of every newer Gateway feature. Pin a compatible pair after a real paper smoke check.

Run this package on **Bun**, using Bun's `node:net`/EventEmitter compatibility for the client library. The compatibility documentation supports this choice, but does **not** certify `@stoqey/ib` end to end. The first paper smoke must exercise connection/handshake, incoming events, order/status/cancel, socket loss and reconnect under the pinned Bun version. Record that result; import success alone is insufficient. No silent Node.js/Python sidecar fallback—report a runtime incompatibility if one appears, fix it within the adapter/dependency boundary or obtain approval for a changed plan.

### Gateway setup

Start with native IB Gateway on the development machine if that avoids container setup. Configure socket access, **disable Read-Only API**, select paper, and record the exact paper account after checking the Gateway's PAPER interface. Use a fixed nonzero client ID (default 17) and require the configured account in `managedAccounts`; never default to the first managed account. A port number or `DU` prefix alone is not proof of paper mode; startup readiness depends on trusted gateway configuration and that verified account binding. No live-mode option exists in this product.

Provide deployment config in `infra/ibkr/` based on [gnzsnz/ib-gateway-docker](https://github.com/gnzsnz/ib-gateway-docker). Actual IBC image variables include `TWS_USERID`, `TWS_PASSWORD` or a password-file secret, `TRADING_MODE=paper`, `READ_ONLY_API=no`; they are **not** `IBKR_ACCOUNT`/`IBKR_PASSWORD` login variables. Pin an ARM64-supported image digest. Published IBC compose maps host **127.0.0.1:4002 to container 4004** through socat (native Gateway usually uses 4002); inspect the selected image rather than assuming identical internal ports. Bind API/VNC only to loopback/private container network; VNC stays off unless needed for login. Image migration can change variables; never use an unpinned `latest`.

2FA/manual login may be required, and daily restart/weekly reauthentication exists; do not promise a perpetual one-time login. Reconnect the socket with bounded backoff, mark the venue unavailable and re-fetch account/orders before re-enabling writes. Do not defeat 2FA or leak gateway ports through the public reverse proxy. [API settings](https://interactivebrokers.com/docs/tws-api/doc/api-settings.md), [reauthentication](https://interactivebrokers.com/docs/tws-api/doc/tws-settings/daily-weekly-reauthentication.md).

### TWS mapping

Use actual installed library signatures. The correct connection shape is `new IBApi({host,port,clientId}).connect()`, not a guessed `connect(host,port,id)` overload. Register event listeners before connecting. Await `nextValidId`, synchronize IDs with observed orders, and allocate sequential IDs durably; never reset the broker's order sequence to resolve a collision.

| Boundary           | TWS requests / events                                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account            | `reqManagedAccts`, `reqAccountSummary(reqId,"All",tags)` filtered to configured account; `accountSummaryEnd` marks initial completeness; `reqPnL` for day PnL                                                     |
| Holdings           | `reqPositions` + `position`/`positionEnd`, filtered to owned account; subscribe to updates where needed                                                                                                           |
| Stocks/ETFs        | `reqMatchingSymbols`, then qualified `reqContractDetails`; persist `conId`, currency, exchange, multiplier and market-rule metadata                                                                               |
| Options            | `reqSecDefOptParams` for underlying; choose explicit expiry/strike/right/trading class/multiplier, then qualify that exact contract. Do not request every full option chain with ambiguous `reqContractDetails`   |
| Quotes             | `reqMktData`; `reqMarketDataType` and actual `marketDataType` callback; price tick/option computation callbacks; cancel subscriptions on teardown                                                                 |
| Read-only research | `reqScannerParameters`, bounded `reqScannerSubscription`/`scannerData` + qualified contracts, `reqHistoricalData`/historical callbacks; honor pacing/entitlements/session metadata and cancel owned subscriptions |
| Place              | `placeOrder(orderId, contract, order)` with configured account, MKT/LMT as supported, explicit TIF and persistent `orderRef`                                                                                      |
| Cancel             | `cancelOrder` for the owned client/order; distinguish pending cancel from confirmed cancel and partial-fill races                                                                                                 |
| Reconcile          | `reqOpenOrders`, `reqCompletedOrders`, `reqExecutions`; deduplicate execution IDs, track `permId`, and retain local history across daily broker-history limits                                                    |

`reqAccountSummary` is not a two-second live balance feed: initial values arrive, then updates roughly every three minutes. Preserve per-field received times; use appropriate account/PnL subscriptions for fresher display. Average cost conventions for options can include multipliers—normalize deliberately, never compare directly to a quoted premium without verifying units.

Data types: 1 live, 2 frozen, 3 delayed, 4 delayed-frozen. `reqMarketDataType(3)` asks for delayed data but the broker can return a better entitled type; label the callback result, not the requested type. Free delayed data is not a promise of every option/greek: option greeks normally require both option and underlying subscriptions. Missing greeks show unavailable. [Delayed data](https://interactivebrokers.com/docs/tws-api/doc/md/delayed-data.md), [options/greeks](https://interactivebrokers.com/docs/tws-api/doc/md/option-greeks.md), [option lookup](https://interactivebrokers.com/docs/tws-api/doc/contracts/option-chains.md).

Buy stock/ETF shares and long single-leg options; sell only owned units under account reservations. IBKR option market orders are only enabled if current data, permissions and instrument support permit; our common options UX defaults to explicit limits. Brackets, if later requested, use native parent/child `parentId` and transmit ordering, not a guessed generic OCA conversion; they are outside this specification's single-leg order scope.

Credentialed acceptance: verified PAPER account; genuine balance/holdings/stock and option quotes; user-confirmed stock limit submission/status; confirmed cancellation of a resting order; valid option limit submission/status/cancellation. Capture fills if the session permits; otherwise capture genuine pending/held/cancel results and report fill verification outstanding. Paper fills are IBKR's simulation, not real-market executions. Do not synthesize your own fills or downgrade to read-only when access is missing.

## 10. Testing and evidence

Pinned Bun workspace, TypeScript strict, **Effect 4**, template **Vitest/@effect/vitest and browser/component tests**. Keep `bun:test` for shared boundary packages; preserve the template harness. Inject network/time/services and isolated temporary `bun:sqlite` databases. Root `bun run typecheck` checks app/shared projects; execution is not typechecking. Ordinary tests never contact real brokers/model/Telegram or spend tokens.

| Layer / owner                        | Required consumer-visible cases                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared contract / default bootstrap  | Decimal quantities; option identifiers/multipliers/currencies; partial/canceled/unknown states; capability errors; reusable scenario harness compiled against the canonical contract                                                                                                                                                                                                     |
| OKX adapter / OKX lane               | Exact signing bytes/query/body; immutable demo header; top-level AND per-item errors; spot base-vs-quote units; OPTION market rejection; limit option premium currencies; tick/lot rules; ack is working; fill/cancel reconciliation; missing data and timeout outcome                                                                                                                   |
| IBKR adapter / IBKR lane             | Snapshot end markers and account isolation; correct qualified contract; option multiplier; delayed/frozen flags; nextValidId ordering; duplicate/partial/corrected executions; cancel-vs-fill race; disconnect-after-send; reconnect/account mismatch; daily history gaps                                                                                                                |
| API policy / OKX lane                | Concurrent/replayed/expired confirms; token/session/hash mismatch; restart between DB commit and send; unknown outcome cannot resubmit; stale quote and changed holdings; cancel still works without a quote; reservations prevent oversell and premium-cap bypass                                                                                                                       |
| Voice/model / OKX lane               | Real PCM-to-WAV contract; silence/over-cap/canceled stream; "buy fifteen" vs "buy fifty"; venue/expiry ambiguity; fractional holdings; negative utterance; malicious tool text; malformed tools; model timeout; spoken yes never sends; no embedded provider key                                                                                                                         |
| Research/presentation / platform     | Natural summary/trending-stock/NVDA-chart/option requests select correct components; actual result IDs/contract filters; metric/universe labels; missing entitlements/Greeks/history; invalid or invented prices/citations; out-of-order/gapped bars and decimal units; SDK image failures; malicious UI props; late results cannot replace a review                                     |
| Asset news / platform                | Independent subscribe/unsubscribe without trading rights; consented inferred interests/exclusions/expiry/reset; no raw transcript/account-size leakage; empty scope skips calls; overlapping minute jobs/rotation/cache; source-ID/asset/profile validation; timestamps; injected snippets; dedup/corrections; mute/quota/rate limits; restart/UNKNOWN sends; no news-to-trade execution |
| UI / OKX lane                        | Input-envelope routing; audio is not a tap; NO initial selection; countdown and expired review; no stale result replacing current card; confirm only after deliberate selection; reconnect state and exit dialog                                                                                                                                                                         |
| Credentialed integration / each lane | Real account reads plus explicitly confirmed create/status/cancel for the supported primary and option instruments; independently fetch and save sanitized broker ID/status evidence                                                                                                                                                                                                     |

The shared broker-testkit supplies deterministic scenario transports, not assertions about incidental field counts. Each lane invokes the same behavior contract suite from its own test entry. A method merely resolving, a returned array length or a source-text match is not proof of trading behavior. A network test skipped for missing credentials is labeled **not verified**, not green integration.
Boundary packages use `bun test` and explicit TypeScript checking. Root TanStack keeps template Vitest/Effect/browser checks and runs Vite/Nitro through Bun. G2 scripts use local Vite through Bun; native simulator/STT/Gateway remain external. Scoped commands (lane-package tests exist once their source is implemented):

```bash
bun run --filter @heads-up/contracts test
bun run --filter @heads-up/connector-okx test
bun run --filter @heads-up/connector-okx typecheck
bun run --filter @heads-up/connector-ibkr test
bun run --filter @heads-up/connector-ibkr typecheck
bun run test:unit -- src/server
bun run typecheck
bun run --filter @heads-up/g2 test
bun run --filter @heads-up/g2 typecheck
```

Each lane finishes edits before its narrow check. Integration owner runs the affected cross-boundary journey after merge; do not keep running whole suites during implementation. No unobserved test totals or machine-independent latency claims in documentation.

### Official simulator proof

```bash
bun run --filter @heads-up/g2 dev --host 0.0.0.0
bun run --bun evenhub-simulator http://127.0.0.1:5173 --automation-port 9898
```

Use documented automation: `GET /api/ping`, `GET /api/screenshot/glasses`, `GET /api/console`, `POST /api/input` with `up`, `down`, `click`, `double_click`, `long_press`, `long_press_release`, `context_menu`. Wait for actual app readiness; do not depend on a guessed startup delay. Screenshots use the **lens framebuffer**, not only the HTML companion.

Simulator journey: pair → real account view → speak a harmless holdings query using the computer mic → speak a priced trade → NO cancels → new review → YES + tap submits → actual broker status → cancel a separate resting order. Repeat with the other venue without changing the frontend. Capture displayed statuses and console errors. A typed transcript tests the interpreter only; a recorded WAV tests server STT, not the physical G2 mic. Keep these distinct in the evidence report.

Research journey on the actual lens framebuffer: ask for a factual summary → trending stocks with metric/window/universe → NVDA history graph with real bars/range/source → exact option list and supported filters → select a contract without submitting. Verify readable monochrome graph and missing-data states, range navigation, same canonical facts on the companion, no invented values and no research update interrupting review. Capture kit-branded companion and native lenses; compare typography/colors/mark/components to the supplied kit, not external style references. Separately subscribe to SeeThrough News, verify model-selected relevant news and “Why this news?”, then correct/exclude an interest, reset and unsubscribe; none of these operations may enable broker writes. Real history/scanner/news-provider access is required for end-to-end proof; fixture renderings alone are not live market evidence.

If hardware is available: QR sideload on a reachable LAN URL, explicit backend whitelist/CORS, same speech journey through the G2 mic, phone-lock/relaunch and plugin-switch behavior. Simulator results alone cannot establish BLE timing or hardware audio; physical-device QA remains a separate technical acceptance gate.

## 11. Infrastructure, configuration and packaging

One Bun/Nitro application (port 3000), persistent SQLite trading state, private STT/cache and Gateway. Todo PGlite/Postgres are reference code, never the trading store. No Redis, queue service, Kubernetes or mandatory cloud database. Docker pins Bun 1.4.4 and `bun.lock`; Ubuntu VPS is the only deployment target. Shutdown disposes scopes, stops audio ingress and drains dispatch without resending before closing resources. Liveness is non-sensitive; readiness separates broker/provider failures.

Development: template app on 3000 and SDK bridge on 5173, both through Bun. Deployment: Ubuntu VPS, Docker Compose and Caddy for TLS/WS forwarding to one app origin. Publish HTTPS only; keep Gateway, STT, database and telemetry private. See [VPS deployment](docs/guides/app-docker.md). Phone localhost is not the VPS; packaged SDK origins still need explicit CORS/preflight/WS handling and an exact network whitelist.

`.env.example` defines server/build config; optional telemetry stays separate. `SWISSAI_*`, `STT_*`, `OKX_*`, `IBKR_*`, `TWS_*`, `TELEGRAM_*`, `NEWS_*`, `BRAVE_SEARCH_API_KEY` and `DATA_DIR` are server-only. Only public `VITE_API_BASE_URL` enters SDK assets. Scope env per service; disable sensitive replay/autocapture. News readiness separately reports scheduler, model-search, sources and Telegram delivery failures.

Environment rules:

- `SWISSAI_MODEL` and endpoint intentionally blank until configured. No model-selection UI.
- `STT_BASE_URL` includes `/v1`; optional key supports another compatible STT server.
- `OKX_PROFILE=global-demo` maps only to a reviewed regional endpoint profile; no arbitrary signed URL.
- `IBKR_ACCOUNT` binds broker reads/writes; `TWS_USERID`/`TWS_PASSWORD` are gateway login values. Native Gateway needs no Docker login env. Pass container secrets via secret files outside version control where practical.
- `IBKR_CLIENT_ID=17` is not an account identifier. `IBKR_PORT=4002` is the client-facing development port; container service mapping is documented in §9.
- Policy constants from §7 live in tested server policy config; do not inflate the env file with unused toggles. No production trading toggle exists.

Manifest: user-visible name **SeeThrough**, edition `202601`, valid package ID, installed `min_sdk_version`, `g2-microphone` and our exact network origins. Reuse the supplied Aperture app icon. Build Vite assets with Bun, then invoke the locally installed CLI with `bun run --bun evenhub pack app.json dist --sdk-ver 0.0.16 -o see-through.ehpk` from `apps/g2`. CLI derives `min_app_version`; do not manually pin an unverified minimum. The official simulator's native executable still runs as native code; verify its launcher/CLI under Bun rather than assuming Node shebangs are harmless. [Packaging](https://hub.evenrealities.com/docs/ship/packaging).

## 12. Module ownership and application composition

| Module                        | Responsibility                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/**`                      | TanStack/React companion, Effect application/policy services, HTTP routes and Telegram integration                         |
| `apps/g2/**`                  | Browser-safe SDK/lens renderer, gesture routing and microphone transport using the shared view model                       |
| `packages/contracts/**`       | Canonical Effect wire schemas, typed service boundaries, research/presentation, broker, news/profile and Telegram protocol |
| `packages/broker-testkit/**`  | Reusable deterministic offline connector scenarios and integrity assertions                                                |
| `packages/connectors/okx/**`  | OKX demo transport, signing, metadata normalization and broker lifecycle                                                   |
| `packages/connectors/ibkr/**` | IBKR paper socket/session, metadata normalization and broker lifecycle                                                     |
| `infra/{app,stt,ibkr}/**`     | Ubuntu application, private transcription and private Gateway configuration                                                |

Platform services depend on shared broker interfaces, not concrete connector internals. The sole application composition root, `src/server/main.ts`, registers both real adapters and binds HTTP/WebSocket lifecycles. Compose wiring assembles the application and private dependencies; no per-venue API or duplicate authorization stack.

Inject deterministic scenarios only in offline tests. Production never imports testkit fixtures as fallback adapters. Shared contract/configuration changes must migrate every affected caller together; application integration validates both venues and Telegram through the same durable policy.

## 13. Completion criteria

- [ ] Real configured Swiss AI LB endpoint/model successfully performs read tools and structured proposals; nothing hardcoded to GLM.
- [ ] One frontend runs in the official simulator and, if available, phone/G2; lens output is SDK containers, not an HTML mockup.
- [ ] Tool-grounded summary, trending/ranking, actual historical chart and supported option components render on native lenses and React; the LLM selects typed components/data refs, and server schemas/provenance reject invented data or arbitrary UI.
- [ ] SeeThrough naming, Aperture assets, kit tokens/typography/component treatments and calm copy are applied; no competing template/external design authority. G2 uses the kit's monochrome adaptation and real SDK images, not HTML chart proof.
- [ ] Actual mic PCM reaches server STT and produces a reviewable transcript/intent; typed tests are reported separately.
- [ ] Both adapters report real paper/demo account/holdings/quotes and submit/reconcile/cancel real broker-owned orders.
- [ ] Separate explicit SeeThrough News subscription lets the LLM maintain consent-scoped interests and select real cited news; minute cron deduplicates jobs/stories; actual opt-in Telegram message ID and shared React/active-G2 inbox are verified. Editable exclusions/reset/unsubscribe, mute, quotas and uncertain sends never bypass privacy or trading policy.
- [ ] Stock/ETF and specified single-leg option flows meet capability/entitlement checks; unavailable requested capability is reported, not replaced silently.
- [ ] Every broker mutation, including cancel, uses the same default-NO immutable review and explicit tap. Duplicate/restarted/unknown operations never blindly resend.
- [ ] Unit, contract, policy, voice and actual-surface simulator checks have recorded commands/results; broker and model integration evidence is independently labeled.
- [ ] Both real adapters are registered in the single application composition; the cross-venue simulator journey passes and actual prerequisites/limits are documented. Package-local checks do not replace cross-boundary proof.

### Primary documentation index

- [Even architecture](https://hub.evenrealities.com/docs/get-started/architecture), [first app](https://hub.evenrealities.com/docs/get-started/quickstart/first-app), [display](https://hub.evenrealities.com/docs/build/display), [events/audio](https://hub.evenrealities.com/docs/build/device-apis), [ASR source](https://github.com/even-realities/evenhub-templates/tree/main/asr).
- [Even simulator](https://hub.evenrealities.com/docs/test/simulator), [networking](https://hub.evenrealities.com/docs/build/networking), [lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle), [packaging](https://hub.evenrealities.com/docs/ship/packaging).
- [OKX v5](https://www.okx.com/docs-v5/en/): Demo Trading Services, REST Authentication, instruments, balances, trade/order parameters and order status.
- [IBKR TWS index](https://interactivebrokers.com/docs/tws-api/llms.txt), [account summary](https://interactivebrokers.com/docs/tws-api/doc/accounts/summary.md), [order status](https://interactivebrokers.com/docs/tws-api/doc/order-management/order-status.md), [execution/history semantics](https://interactivebrokers.com/docs/tws-api/doc/order-management/execution-details.md), [next valid ID](https://interactivebrokers.com/docs/tws-api/doc/next-valid-id.md), [Node client](https://github.com/stoqey/ib), [Gateway deployment](https://github.com/gnzsnz/ib-gateway-docker).
- [Speaches installation](https://speaches.ai/installation/), [transcription](https://speaches.ai/usage/speech-to-text/).
- [Bun compatibility](https://bun.sh/docs/runtime/nodejs-compat.md), [HTTP server](https://bun.sh/docs/runtime/http/server.md), [WebSockets](https://bun.sh/docs/runtime/http/websockets.md), [SQLite](https://bun.sh/docs/runtime/sqlite.md), [workspaces](https://bun.sh/docs/pm/workspaces.md), [runtime flags](https://bun.sh/docs/runtime.md), [tests](https://bun.sh/docs/test.md), [TypeScript](https://bun.sh/docs/runtime/typescript.md).

Evidence limits: source/template/shared checks do not establish live broker, Telegram, STT or Swiss AI LB operation. No order, message send, model request or physical G2 verification may be claimed without recorded evidence. Missing access blocks the affected acceptance; it never shrinks requirements to read-only or local simulation.
