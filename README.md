<p align="center">
  <img src="./brand-kits/svg/app-icon.svg" alt="SeeThrough Aperture Icon" width="96" height="96" />
</p>

<h1 align="center">SeeThrough</h1>

<p align="center">
  <strong>Clarity before every move.</strong>
</p>

<p align="center">
  Voice-first market research, deliberate OKX Demo execution, and cited Telegram asset news — built natively for <strong>Even Realities G2</strong> smart glasses.
</p>

<p align="center">
  <a href="#what-seethrough-does">Features</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quick-start--setup">Setup</a> ·
  <a href="#verification--tests">Tests</a> ·
  <a href="#honest-scope--disclosures">Disclosures</a>
</p>

---

Trading should not live behind layers of phone menus and cluttered dashboards. **SeeThrough** brings calm, grounded market intelligence and human-authorized execution directly to Even G2's `576×288` monochrome lenses.

> **Core Principle:** The model proposes. Deterministic server code validates. **You** authorize every broker action with an explicit glasses tap on a **default-NO** review ticket.

---

## What SeeThrough Does

### 1. Grounded Voice Research & Native G2 Charts

On the glasses home screen, there are only two choices: **Speak** and **Speak (phone mic)**. Ask naturally for holdings, quotes, rankings, options, or historical price graphs:

- _"Show a one-month BTC-USDT chart on OKX."_ — Renders a native monochrome graph directly on the G2 lenses using SDK image containers (`≤288×144`), hydrated from real OKX candle data with source and freshness labels.
- _"What are the most active spot pairs on OKX?"_ — Displays a bounded ranking with explicit metric, window, and covered universe.
- _"Show BTC call options on OKX."_ — Lists exact venue-qualified contracts with expiry, strike, multiplier, premium currency, and available Greeks — never a vague symbol guess.
- **Zero hallucinated numbers:** The AI model selects only typed presentation components (`summary`, `ranking`, `chart`, `options`) and verified tool-result IDs. Every price, bar, quantity, and citation is hydrated by server Effect Schemas.

### 2. Deliberate, Default-NO Execution on OKX Demo

Voice can draft an order — it can **never** execute one.

- _"Draft a limit buy of BTC-USDT on OKX."_ — Missing terms trigger a concise clarification question.
- Every place or cancel intent lands on an **immutable 30-second review ticket** with **`NO` selected first**. Saying _"yes"_ does nothing.
- Only a deliberate tap after selecting **`YES`** consumes the hashed single-use approval token inside a synchronous SQLite transaction (`WAL`, `synchronous=FULL`) before dispatching to OKX Demo (`x-simulated-trading: 1`).
- **Crash-safe reconciliation:** Duplicate confirmations return the existing operation; transport failures transition to `UNKNOWN` and reconcile against OKX order/fill records rather than blindly resending. Cancellations go through their own separate review.

### 3. SeeThrough News — Opt-In Telegram + Shared G2 Inbox

An independent, default-disabled asset news companion that keeps you informed without turning chat into a trading risk:

- **Per-user isolated Telegram subscriptions:** Each private Telegram user owns an isolated watchlist, interest profile, mute state, and delivery quota. `/start` onboards without enabling delivery; `/subscribe` or explicit voice consent opts in.
- **Cited discovery:** A private one-minute cron queries Brave News Search against an allowlisted set of publishers, validates every citation server-side, and syncs stories to both private Telegram and the active G2 unread inbox.
- **Strict boundaries:** Separate opt-in for research-derived personalization (30-day expiry, editable exclusions, instant `/reset` and `/unsubscribe`). Zero trading authority, zero account balances in notifications, and zero raw audio retention.

---

## How It Works

| Surface                              | Role                                                                                                                                                                                                           | What It Never Does                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Even G2 Glasses** (`apps/g2`)      | Daily voice interface: **Speak**, grounded native views (`summary`, `ranking`, `chart`, `options`, unread news), and **default-NO** tap reviews.                                                               | No nested venue menus, no browser DOM chrome, no spoken trade confirmation.                                   |
| **Even App WebView** (`/g2/`)        | One-time setup and session status: enter personal OKX demo API credentials matching the backend's configured global/EEA region over HTTPS (encrypted server-side), launch Telegram handoff, or forget session. | Never a trading dashboard; credentials are cleared from inputs immediately and never saved in `localStorage`. |
| **Public Website** (`/`)             | Single Apple-HIG informational page explaining capabilities and G2 installation, plus downloadable [`BACKEND_SETUP.md`](./public/BACKEND_SETUP.md).                                                            | No login, no browser trading controls, no embedded secrets.                                                   |
| **Telegram Bot** (`SeeThrough News`) | Opt-in cited asset headlines and structured preference commands (`/watch okx <id>`, `/unwatch`, `/exclude`, `/mute`, `/reset`, `/unsubscribe`).                                                                | No trading commands, no arbitrary chat ingestion, no shared portfolio leakage.                                |

---

## Architecture

```mermaid
flowchart LR
  G["Even G2 Lenses & Mic<br/>(576×288 Monochrome)"] <-->|BLE via Even App| P["Phone SDK WebView<br/>(apps/g2 · Setup & Bridge)"]
  S["Official G2 Simulator<br/>(0.9.5 · Dev/Demo)"] <-->|SDK Bridge| P
  P <-->|Authenticated HTTPS / WSS| API["Bun + Effect 4 Backend<br/>(src/server/main.ts)"]
  API --> STT["Private Speaches STT<br/>(16 kHz PCM → WAV)"]
  API <-->|Read / Propose Tools Only| LLM["GLM5.3 Flash<br/>(Tool-Capable LLM)"]
  API --> DB[("bun:sqlite<br/>Approvals · Ops · News")]
  API --> OKX["OKX v5 Demo Adapter<br/>(x-simulated-trading: 1)"]
  CRON["VPS 1-Min Cron"] -->|Private Token| NEWS["Effect News Pipeline"]
  NEWS <-->|search_news| LLM
  NEWS --> BRAVE["Brave News Search"]
  NEWS --> DB
  API -->|Opt-In Cited Alerts| TG["Telegram Bot<br/>(SeeThrough News)"]
```

### Design & Engineering Principles

- **Effect 4 Throughout:** Typed error channels, scoped resource lifecycles, and strict `Effect Schema` decoding (`onExcessProperty: "error"`) at every HTTP, WebSocket, model, and broker boundary.
- **Exact Financial Arithmetic:** All prices, quantities, tick/lot checks, and USD conversions run in `decimal.js` on the server — never floating-point math or LLM arithmetic.
- **Multi-Tenant Personal Isolation:** Each user's OKX Demo credentials are validated against OKX, encrypted at rest with a server-only 32-byte master key (`PERSONAL_ACCOUNTS_KEY`), and isolated into per-account SQLite databases and broker runtimes.
- **Aperture Design System:** Visual identity follows Apple Human Interface Guidelines (_Clarity · Deference · Depth_) defined in [`brand-kits/BRAND.md`](./brand-kits/BRAND.md) and [`brand-kits/tokens.css`](./brand-kits/tokens.css), adapted cleanly to G2's 16-level monochrome green display.

### Repository Layout

```text
├── apps/g2/                     # Native Even G2 SDK 0.0.16 app, monochrome chart rasterizer & setup webview
├── packages/contracts/          # Canonical Effect Schemas (broker, research, platform, news-profile, telegram)
├── packages/connectors/okx/     # OKX v5 regional demo connector (signing, spot & options, reconciliation, market data)
├── packages/broker-testkit/     # Shared deterministic offline broker contract test suite
├── src/
│   ├── features/landing/        # Informational Aperture-branded landing page
│   └── server/                  # Effect 4 HTTP/WSS runtime, SQLite policy/approvals, voice/STT, research, multi-user news & tenant isolation
├── prompts/                     # Runtime prompts for grounded research/trading (TRADER.md) and news (NEWS.md)
├── infra/                       # Ubuntu VPS Docker Compose + Caddy TLS + private Speaches STT + minute news cron
├── brand-kits/                  # Aperture brand guidelines, design tokens, and SVG/PNG logo assets
└── public/BACKEND_SETUP.md      # Complete operator deployment, HTTPS, encryption & Beta installation guide
```

---

## Quick Start & Setup

### Prerequisites & Required Entitlements

| Requirement                   | Details                                                                                                                                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime**                   | [Bun `1.4.4`](https://bun.sh) with the repository's single `bun.lock`.                                                                                                                                                                   |
| **OKX Demo Account**          | Demo-issued read/trade API key, secret, and passphrase created inside OKX **Demo Trading**, with `OKX_PROFILE=global-demo` or `eea-demo` matching the issuing region. Never enable Withdraw. Live real-money accounts are not supported. |
| **Model Endpoint**            | GLM5.3 Flash via an OpenAI-compatible, tool-capable model endpoint (`SWISSAI_BASE_URL`, `SWISSAI_API_KEY`, `SWISSAI_MODEL`), verified at startup by a read-only tool probe.                                                              |
| **Private STT**               | A private OpenAI-compatible transcription service such as [Speaches](https://speaches.ai/) (`STT_BASE_URL`, `STT_MODEL`, e.g., `Systran/faster-whisper-small`).                                                                          |
| **Encryption Key**            | 32-byte server-only hex key (`openssl rand -hex 32`) in `PERSONAL_ACCOUNTS_KEY` for encrypting personal OKX demo credentials.                                                                                                            |
| **Optional: SeeThrough News** | Telegram BotFather token + webhook secret, Brave Search API key (`BRAVE_SEARCH_API_KEY`), explicit allowed publisher hosts (`NEWS_SOURCE_HOSTS`), and a random `NEWS_CRON_TOKEN`.                                                        |

### 1. Install & Configure Locally

```sh
bun install --frozen-lockfile
cp .env.example .env
```

Fill `.env` privately (never commit secrets). See [`.env.example`](./.env.example) for all server-only variables.

### 2. Build & Run the Backend + Website

```sh
# Build the G2 bundle against your backend origin and copy it into public/g2
VITE_API_BASE_URL="http://127.0.0.1:3000" bun run --filter @heads-up/g2 build
rm -rf public/g2 && cp -R apps/g2/dist public/g2

# Build and start the unified Bun/Nitro server (website + /g2/ + /v1/* + WS /v1/events)
bun run build
bun run start
```

The server listens on `http://127.0.0.1:3000` (`/` informational site, `/g2/` Even App setup entry, `/healthz` liveness).

### 3. Run in the Official Even G2 Simulator

From `apps/g2`:

```sh
bun run --bun evenhub-simulator http://127.0.0.1:3000/g2/ --automation-port 9898
```

Connect your OKX demo credentials in the simulator's setup webview, allow laptop microphone access, and use **Speak** or **Speak (phone mic)** on the native `576×288` lens preview.

### 4. Package `.ehpk` for Even G2 Beta / Hardware Testing

```sh
# Build against your deployed HTTPS origin
VITE_API_BASE_URL="https://your-domain.example" bun run --filter @heads-up/g2 build

# Pack the installable .ehpk archive from apps/g2
cd apps/g2
bun run --bun evenhub pack dist/app.json dist --sdk-ver 0.0.16 -o see-through.ehpk
```

Upload `see-through.ehpk` in **Even Hub → Builds**, promote it to **Beta**, accept your Testing group invite, and install via **Even App → Me → Beta tester → Install**.

### 5. Production Hosting (Ubuntu VPS + Docker + Caddy)

Full server hosting, TLS/WSS reverse proxy, private Speaches STT setup, webhook registration, backups, and minute news cron instructions live in **[`public/BACKEND_SETUP.md`](./public/BACKEND_SETUP.md)** and [`docs/guides/app-docker.md`](./docs/guides/app-docker.md).

```sh
export APP_DOMAIN="your-actual-dns-name"
export APP_ENV_FILE="/etc/headsup/app.env"
export STT_IMAGE_DIGEST="sha256:<reviewed-speaches-image-digest>"

docker compose -f infra/app/compose.yaml -f infra/stt/compose.yaml up -d --build
```

Only Caddy ports `80`/`443` are public. The Bun app (`127.0.0.1:3000`) and Speaches STT (`8000`) stay private; `/internal/*` is blocked at public ingress.

---

## Verification & Tests

Run all workspace typechecks and offline test suites without external network credentials:

```sh
# Typechecking (root app, Bun server, shared contracts, OKX connector, G2 frontend)
bun run typecheck
bun run --filter @heads-up/connector-okx typecheck
bun run --filter @heads-up/g2 typecheck

# Scoped offline test suites
bun run --filter @heads-up/contracts test
bun run --filter @heads-up/broker-testkit test
bun run --filter @heads-up/connector-okx test
bun run --filter @heads-up/g2 test
bun run test:server
bun test src/server/tenants.test.ts src/server/application.test.ts
bunx vitest run src/routes/index.test.tsx
```

### Observed Local Verification Results

| Suite / Check                                                    | Result                  | Coverage Highlights                                                                                                                                                   |
| ---------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run typecheck` + `@heads-up/connector-okx` + `@heads-up/g2` | **Passed**              | Zero TypeScript errors across browser, Bun server, shared contracts, OKX connector, and G2 app.                                                                       |
| `@heads-up/contracts test`                                       | **12 passed, 0 failed** | Exact decimal wire schemas, option terms/multipliers, `AdapterError` outcome truth, strict research & news schemas.                                                   |
| `@heads-up/broker-testkit test`                                  | **3 passed, 0 failed**  | Shared order-state verification and reconciliation contract helpers.                                                                                                  |
| `@heads-up/connector-okx test`                                   | **22 passed, 0 failed** | HMAC-SHA256 signing, immutable `x-simulated-trading: 1` header, spot & option limits, ack ≠ fill, `UNKNOWN` recovery, HTTP status mapping, option Greeks.             |
| `@heads-up/g2 test`                                              | **51 passed, 0 failed** | Default-NO review lifecycle, deliberate YES tap gating, native `576×288` chart/summary/ranking renderers, unread news, phone mic fallback, strict wire decoders.      |
| `bun run test:server`                                            | **41 passed, 0 failed** | Atomic token consumption, oversell/budget guards, restart recovery, multi-user Telegram isolation, consent/exclusions/reset, quota/mute, `UNKNOWN` send preservation. |
| `src/server/{tenants,application}.test.ts`                       | **11 passed, 0 failed** | Encrypted personal OKX enrollment, cross-tenant routing isolation, WebSocket auth binding, concurrent request/capture serialization.                                  |
| `src/routes/index.test.tsx`                                      | **2 passed, 0 failed**  | Informational landing page links, zero forms or operational dashboard controls.                                                                                       |
| Production builds (`@heads-up/g2` + `bun run build`)             | **Passed**              | Clean Vite + Nitro Bun output and verified `.ehpk` packaging pipeline (`evenhub pack`).                                                                               |

Detailed verification logs and evidence policies are tracked in [`docs/platform.md`](./docs/platform.md).

---

## Honest Scope & Disclosures

### Pre-Existing Libraries, Template & APIs

- **Base Template:** Bootstrapped from an Effect 4 + TanStack Start + React 19 + Tailwind CSS 4 Bun repository template (retained template tests and optional engineering docs remain in `docs/`, while template telemetry/analytics surfaces are disabled on SeeThrough product routes).
- **Core Libraries:** `effect` (`4.0.0-beta.47`), `@tanstack/react-router` / `@tanstack/react-start`, `react` (`19.2.0`), `tailwindcss` (`4.0.6`), `decimal.js` (`10.6.0`), `bun:sqlite`, `@evenrealities/even_hub_sdk` (`0.0.16`), `@evenrealities/evenhub-cli` (`0.2.0`), `@evenrealities/evenhub-simulator` (`0.9.5`).
- **External APIs & Services:** OKX v5 Demo Trading REST API, GLM5.3 Flash (OpenAI-compatible endpoint), Speaches faster-whisper STT, Brave News Search API, Telegram Bot API.

### Known Limits & Verification Boundaries

- **Demo only:** SeeThrough executes exclusively against explicitly selected OKX global/EEA demo profiles (`x-simulated-trading: 1`). It provides no custody, no withdrawals, and no live real-money trading. On request the model gives trade recommendations grounded in the market and account data it just read; they are model opinions on demo funds, and only a tap on the displayed ticket places an order.
- **Offline vs. Live Evidence:** The automated tests above use deterministic scripted transports and isolated SQLite databases; they do **not** constitute live exchange fill proof, live Telegram delivery proof, or physical G2 hardware proof. Any live broker order IDs, Telegram message IDs, and simulator/hardware footage are recorded separately during credentialed runs without committing secrets or raw audio.
- **Physical Glasses Status:** Native rendering and setup flows have been verified against the **Official Even Hub Simulator (`0.9.5`)**; physical Even G2 BLE latency, hardware microphone acoustics, and locked-phone background behavior require separate on-device QA.

### Even G2 SDK & API Feature Requests

1. **Explicit non-zero `eventType` enums:** Protobuf zero-defaulted click events require careful envelope disambiguation so audio/system callbacks can never alias a tap event.
2. **Native sparkline / polyline chart primitive:** Rendering market charts currently requires host-side monochrome rasterization and paced `updateImageRawData` transfers (`≤288×144`); a lightweight vector/sparkline container would reduce BLE latency and memory overhead.
3. **Hardware vs. phone microphone capability & permission query:** Exposing an explicit pre-capture readiness/permission API would let apps present the phone-mic fallback cleanly before a failed `audioControl` call.

---

<p align="center">
  <strong>SeeThrough</strong> · <em>Clarity before every move.</em><br/>
  OKX Demo Only · Built for Heads Up (Even Realities × TVM Ventures × Daos Hub)
</p>
