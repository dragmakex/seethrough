# SeeThrough — backend setup

**Clarity before every move.** This is the operator guide for the self-hosted backend. The public website is one informational page, not a trading dashboard. Daily operation happens on **Even G2 glasses** and in the separate **SeeThrough News** Telegram chat.

The Even Realities App hosts the SDK bridge on the phone. Its setup webview connects each person's own OKX demo credentials over HTTPS, shows connection status, hands off Telegram linking and forgets the session. It is not a trading dashboard. Credential fields are transient and cleared after submission; credentials persist encrypted on the server, never in localStorage, URLs or analytics. Model/search/Telegram secrets, transcription, policy and durable state stay server-side.

## 1. Prerequisites

- Ubuntu 24.04 LTS VPS, Docker Engine with Compose, a DNS name pointing to it, and inbound TCP 80/443. Restrict SSH.
- Bun **1.4.4** for source builds, the repository and its single `bun.lock`. Use `bun install --frozen-lockfile`; do not replace the lockfile.
- Each user needs an actual OKX **demo-issued** read/trade key, secret and passphrase from the backend's configured region: `global-demo` for the global site or `eea-demo` for keys created on `my.okx.com`. These profiles are not interchangeable; live keys/real-money trading are not supported. Bind keys to your backend's outbound IP where supported and never enable Withdraw.
- Your configured OpenAI-compatible model endpoint, API key and one tool-capable model. A failed compatibility probe blocks model requests; there is no alternate-model fallback.
- A private Speaches-compatible STT service and the exact installed transcription model.
- Optional news: a BotFather-created private bot, numeric owner user ID, webhook secret, Brave Search key and an explicit source-host allowlist.

Missing provider access is a readiness error, not a reason to show fixture balances, fabricated history or sample news. Building the app does not prove any broker order, transcription, Telegram acceptance or physical-device behavior.

## 2. Protect server configuration

Create an owner-only directory outside the checkout, for example `/etc/headsup`, and a mode-0600 `/etc/headsup/app.env` based on `.env.example`. Do not commit or serve this file. Set actual values privately:

| Variables                                                                                          | Purpose                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN=https://your-host`                                                                  | Exact public backend origin; no path or trailing application prefix.                                                                                                                                              |
| `CORS_ORIGINS`                                                                                     | Comma-separated exact origins used by the installed SDK webview. HTTPS only in production. Include the actual hosted app origin; verify the installed Even App's Origin instead of allowing `*`.                  |
| `SWISSAI_BASE_URL`, `SWISSAI_API_KEY`, `SWISSAI_MODEL`                                             | One configured model provider.                                                                                                                                                                                    |
| `STT_BASE_URL=http://stt:8000/v1`, `STT_MODEL`, optional `STT_API_KEY`                             | Private transcription adapter. `localhost` in a container is that container, not the VPS.                                                                                                                         |
| `OKX_PROFILE`, `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE`                               | Demo-only broker authentication. Select `global-demo` or `eea-demo` explicitly to match the key's issuing region; never guess or fail over between signed hosts.                                                  |
| `PERSONAL_ACCOUNTS_KEY`, `PERSONAL_ACCOUNTS_LIMIT=100`                                             | Persistent server-only 32-byte encryption key as 64 hex characters; cap personal accounts. Generate privately with `openssl rand -hex 32`. Never generate an ephemeral fallback or put it in a frontend variable. |
| `NEWS_ENABLED=false`                                                                               | Leave the scheduler disabled until news setup and separate consent are verified.                                                                                                                                  |
| `NEWS_CRON_TOKEN`                                                                                  | A dedicated random token for private minute-cron requests.                                                                                                                                                        |
| `BRAVE_SEARCH_API_KEY`, `NEWS_SOURCE_HOSTS`                                                        | Genuine search credentials and comma-separated permitted publisher hosts.                                                                                                                                         |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_OWNER_USER_ID`, `TELEGRAM_BOT_USERNAME` | Server-only bot credentials, numeric private-chat owner and username without `@`.                                                                                                                                 |

`VITE_API_BASE_URL` is the only SDK build-time public configuration: the exact HTTPS backend origin, never a key. The Compose build derives it from `APP_DOMAIN`. Changing the backend hostname requires rebuilding/repacking the SDK assets and checking both the network whitelist and server CORS origins.

Do not enable Sentry replay, PostHog autocapture or account/message/audio analytics on product surfaces. Raw audio and voice transcripts must not be persisted for personalization.

## 3. Prepare the private STT service

### Private transcription

Review an actual CPU Speaches image for the VPS architecture and set:

```sh
export STT_IMAGE_DIGEST='sha256:<actually reviewed image digest>'
```

The STT overlay uses the app's private Docker network; port 8000 is not public. Install the exact `STT_MODEL` in its persistent model cache using the reviewed image's supported download method. If the image provides `uvx`, the documented Speaches CLI flow is:

```sh
docker compose -f infra/app/compose.yaml -f infra/stt/compose.yaml exec stt \
  sh -lc 'SPEACHES_BASE_URL=http://127.0.0.1:8000 uvx speaches-cli model download Systran/faster-whisper-small'
```

Start the services in the next section before running `exec`. Use your configured model rather than silently substituting this example. Verify the private model registry and a consented short WAV against `/v1/audio/transcriptions`. Audio is bounded to thirty seconds, 16 kHz mono signed PCM; the backend builds the WAV and never accepts spoken trade authorization. See the [official STT installation](https://speaches.ai/installation/) and [transcription guide](https://speaches.ai/usage/speech-to-text/).

## 4. Build and start the backend

### Existing seethrough.trade installation

The existing VPS uses Nginx and hardened systemd services, not Docker. Preserve this installation and the server's unrelated sites; do not start the Compose stack on its occupied HTTPS ports.

| Resource                    | Existing installation                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend                     | `seethrough-web.service`, loopback `127.0.0.1:3003`                                                                                                       |
| Backend configuration       | Root-only `/etc/seethrough/app.env` holds credentials; required `/etc/seethrough/runtime.env` is loaded last for the deployment region and selected model |
| Private transcription       | `seethrough-whisper.service`, loopback `127.0.0.1:8103`                                                                                                   |
| Transcription configuration | Root-only `/etc/seethrough/whisper.env`                                                                                                                   |
| Persistent state            | `/var/lib/seethrough`, including personal-account registry and user databases                                                                             |
| Application releases        | `/opt/seethrough/releases`; each release directory holds the built `.output` and the `prompts` directory, and systemd selects the active one              |
| Minute news scheduler       | `/etc/cron.d/seethrough-news`, using `/etc/seethrough/news-curl.conf` and app port `3003`                                                                 |

After privately updating provider credentials, restart the backend to load them:

```sh
sudo systemctl restart seethrough-web.service
systemctl is-active seethrough-web.service seethrough-whisper.service
curl --fail http://127.0.0.1:3003/healthz
```

Liveness is not provider readiness. After pairing, verify authenticated venue/news readiness and an actual request. Never paste the protected environment files or startup pairing codes into public logs. Keep the former `seethrough-news.timer` disabled when the cron entry is installed; there must be exactly one minute scheduler.

For the EEA installation, `/etc/seethrough/runtime.env` contains `OKX_PROFILE=eea-demo` and the selected `SWISSAI_MODEL`. This deliberate systemd environment overlay overrides the values in the credentials file; edit the deployment region or model here rather than changing signed hosts dynamically. Personal-account enrollment and child runtimes use the same selected region. Do not move an existing deployment between regions without checking every enrolled account's credential region.

An EEA demo account trades its own pair list: `BTC-USDC`, `ETH-USDC` and EUR pairs rather than `BTC-USDT`. Use an instrument the account actually lists in the spoken examples below; an unlisted pair is reported as unavailable, never substituted. Option requests need an account with option permission.

The backend reads `prompts/TRADER.md` and `prompts/NEWS.md` from its working directory at startup and refuses to start without them. Copy `prompts` beside `.output` in every release directory, and make the release readable by the service's dynamic user.

### Fresh Docker installation

From repository root:

```sh
export APP_DOMAIN='your-actual-dns-name'
export APP_ENV_FILE='/etc/headsup/app.env'
docker compose -f infra/app/compose.yaml -f infra/stt/compose.yaml up -d --build
docker compose -f infra/app/compose.yaml logs --tail 50 app
```

`APP_DOMAIN`, `APP_ENV_FILE` and `STT_IMAGE_DIGEST` are Compose interpolation values. The app's `env_file` does **not** automatically populate the operator shell or Compose interpolation.

The image builds the G2 bundle first with the public backend origin, copies it into `public/g2`, then builds the website/backend so Nitro indexes all static assets. Caddy serves HTTPS/WSS through the single Bun process:

- `/` — one-page feature and installation website; no login/dashboard.
- `/g2/` — SDK entry for Even App local testing; a normal browser cannot render the glasses bridge.
- `/BACKEND_SETUP.md` — this downloadable guide, with no deployment secrets.
- `/v1/*` — authenticated application API and first-frame-authenticated WebSocket at `/v1/events`.
- `/healthz` — basic process health, **not** broker/model readiness or live acceptance.
- `/internal/*` — denied at public ingress. The app additionally verifies the cron token.

Only Caddy's 80/443 are public. App port 3000 is host-loopback for cron; STT remains private. Do not publish extra broker/STT/telemetry ports.

The startup **single-use, five-minute operator pairing code** is for the operator demonstration only. Do not give it to public users. Personal users open setup and submit their own OKX demo key, secret and passphrase. The server verifies credentials with OKX before issuing a user-scoped session. On another device or after expiry, reconnect with the same credentials; no shared operator code is needed. Model, transcription, search and broker credentials for other users are never returned to the client.

Personal accounts have separate broker runtimes, SQLite trading/review/history state and news profiles. HTTP and WebSocket requests are routed by an authenticated personal session, never by a user ID supplied in a request body. The account registry stores encrypted credentials under `DATA_DIR`; each user's durable state is separate from the operator database. Back up both registry/user databases and the encryption key separately. Losing the key prevents decrypting stored credentials; rotation needs an explicit migration, not replacement with a new random key. Missing encryption configuration disables personal enrollment with a setup error, never with plaintext storage or a shared-account fallback.

## 5. Install on Even G2

You need G2 glasses, the Even Realities phone app and developer/tester access. There is no claimed public SeeThrough store listing or fabricated download link.

### Local hardware testing

1. Enable Developer Mode / Even Hub in the Even Realities App.
2. Generate a QR for the deployed SDK entry with the installed workspace CLI:

   ```sh
   # Run from apps/g2 after dependency installation.
   bun run --bun evenhub qr --url 'https://your-actual-dns-name/g2/'
   ```

3. In the Even App's **Even Hub** tab choose **Scan QR**. In setup choose personal OKX connection and enter your own demo credentials. Use the separate operator-code flow only if you own the configured demonstration.
4. The glasses home offers **Speak** and **Speak (phone mic)** only. Hold to talk and release to send, or tap to start/stop; requests are bounded to thirty seconds. No venue selection is required. Say the venue/instrument naturally; ambiguity asks for clarification. Read all review pages: NO is the default and a deliberate YES-selection tap authorizes the exact ticket. Spoken “yes, execute” cannot authorize a broker write.

QR testing is not a permanent installation and does **not** establish locked-phone/background behavior. A localhost URL on your laptop is not reachable as localhost on the phone. For a local dev server, use its actual LAN address and configure the backend's exact origin/CORS settings. See [official Local Testing](https://hub.evenrealities.com/docs/test/local-testing).

### Laptop simulator and daily voice flow

From `apps/g2`, launch `bun run --bun evenhub-simulator https://YOUR_HOST/g2/ --automation-port 9898`, using the deployment's actual HTTPS host. No glasses or Bluetooth pairing is required. The simulator's setup webview signs the app into the backend using personal OKX credentials; its native preview stands in for the lenses. Allow the simulator to use the laptop microphone. The operator configures private STT and the LLM endpoint; missing microphone/model/STT access is an explicit failure, not a fake transcript.

- Ask “Show a one-month BTC-USDT chart on OKX” or “What is the latest Bitcoin news?” Results are native, sourced views with Back to the speech home.
- Ask “Draft a limit buy of BTC-USDT on OKX.” Missing quantity/price/contract terms require clarification. Proposals produce immutable, expiring, default-NO reviews; only a physical confirmation tap submits. Canceling an order also needs its own review.
- Ask “Link my Telegram” or explicitly ask to subscribe. Open the generated link in setup and press Start in the bot. This external authorization cannot be bypassed by speech, and pairing alone never opts in. Return to the glasses and explicitly ask to subscribe.
- Separately ask to personalize news from research if wanted. Only canonical asset/topic/evidence facts from consented activity are retained; previous raw audio or transcripts are not backfilled. Ask to mute, unsubscribe, reset, or stop research personalization by voice. Explicit interests and verified account identities constrain model relevance; exclusions and revocation take precedence.

The public website explains these steps; it never hosts voice capture, account data or trading controls. Real hardware/BLE/background acceptance remains separate from simulator testing.

### Packaged Beta installation

Build from source against your actual backend origin:

```sh
# Repository root
VITE_API_BASE_URL='https://your-actual-dns-name' bun run --filter @heads-up/g2 build
# Then run from apps/g2
bun run --bun evenhub pack dist/app.json dist --sdk-ver 0.0.16 -o see-through.ehpk
```

Upload the `.ehpk` to your Even Hub project's **Builds** tab. Add your account to **Testing group**, accept its invitation so it is **Active**, then click the uploaded build's **Private** tag and promote it to **Beta**. In the phone app use **Me → Beta tester → Install**. A Beta build plus Active tester membership is required; Private builds alone do not put the app on the glasses menu.

Verify on a real Beta install: microphone denial, five-minute phone lock, resume, root double-tap system exit dialog and launching another glasses app afterward. Simulator screenshots do not prove BLE, permission or hardware lifecycle behavior. See [official packaging](https://hub.evenrealities.com/docs/ship/packaging) and [Beta Testing](https://hub.evenrealities.com/docs/test/beta-testing).

## 6. Configure optional SeeThrough News

News is independent from trading and disabled by default. Each private Telegram user has a separate subscription, watchlist, interest profile, inbox, mute state and delivery quota. Starting the bot does not subscribe or enable research-history inference.

1. Configure the actual bot token, username, webhook secret, Brave key and permitted source hosts. `TELEGRAM_OWNER_USER_ID` optionally binds the existing G2 owner's news to their private chat; it is not an allowlist for other subscribers. The webhook validates Telegram's secret header and accepts only matching private sender/chat identities.
2. Register `https://your-actual-dns-name/v1/telegram/webhook` through Telegram's `setWebhook`, including the same `secret_token`. Keep the token-bearing Bot API URL and secret in a mode-0600 curl config/request file, not shell history, process arguments or public logs. Verify Telegram's actual response; deployment does not register it automatically. See [Telegram setWebhook](https://core.telegram.org/bots/api#setwebhook).
3. From glasses, say “Link my Telegram.” Open the single-use link in the setup handoff and press Start. The challenge links only the authenticated personal account that requested it; an existing direct-bot feed is disabled when that same private chat becomes linked. The operator's legacy challenge remains restricted to its configured identity. Linking never enables delivery or research-history inference.
4. Other users open the bot and send `/start`, then add genuine instruments with `/watch okx BTC-USDT`, and explicitly send `/subscribe`. `/unwatch okx <instrument-id>`, `/exclude <canonical-topic-id>`, `/reset`, `/mute 60` and `/unsubscribe` affect only the sender. These structured settings are not a chat reader or trading commands. New subscribers receive only watchlist-personalized cited news, never the owner's holdings, research history, sessions or broker access. The authenticated G2 owner keeps separate research-personalization consent and settings.
5. Set `NEWS_ENABLED=true` only after provider/source setup and explicit subscription. Recreate the Compose app or restart `seethrough-web.service` for the existing systemd installation to load the protected environment file.
6. Create root-owned `/etc/headsup/news-curl.conf` for Compose, or retain `/etc/seethrough/news-curl.conf` on the existing systemd host, mode 0600, with `header = "Authorization: Bearer ACTUAL_NEWS_CRON_TOKEN"`. Use the same secret as the app; never publish this file.
7. For a fresh Compose installation, install `infra/app/news.cron` as `/etc/cron.d/headsup-news`, root-owned mode 0644. For the existing systemd installation, retain `/etc/cron.d/seethrough-news` targeting `http://127.0.0.1:3003/internal/news/tick` with `/etc/seethrough/news-curl.conf` instead; do not install the port-3000 Compose entry unchanged. The single minute scheduler calls the DB-owning process, not a second application worker or GitHub scheduler.

The minute scheduler visits a bounded, fair batch of enabled subscriptions. Jobs and result commits are keyed by subscription and minute, with per-user timeouts and send quotas. A failing subscriber does not stop the remaining batch; ambiguous deliveries remain UNKNOWN. Schema migration preserves the previous `owner-news` subscription, its jobs and delivery state. Back up SQLite before upgrading.

No matching articles means no fabricated story. Search/model results are validated before the shared G2 inbox and Telegram outbox are committed. Capture a genuine Telegram `message_id` and the same persisted story on active glasses before claiming delivery. API acceptance is not proof of phone notification display or reading. Ambiguous sends remain UNKNOWN across restart and are never blindly resent.

## 7. Verify broker and voice acceptance deliberately

Use a dedicated paper/demo account. Every **create and cancel** needs a fresh immutable review and explicit glasses tap. Never test by automatically confirming HTTP requests, speaking “yes,” replaying idempotency keys with changed terms or generating new IDs after UNKNOWN outcomes.

- Read actual account/PnL/positions/open orders and exact OKX spot/option metadata, quote modes and source times. Missing data remains unavailable.
- Inspect genuine model-selected summaries, scoped rankings, historical charts and exact option terms. Rankings disclose universe/metric; charts never interpolate fake bars.
- Authorize a small permitted order, record actual broker ID/status/requested/filled/remaining/average-fill-or-null, then separately authorize cancellation of a resting order. Acknowledged, held or canceled is not filled.
- OKX premium/outlay conversion needs a genuine fresh USD index; USDT parity is not assumed.
- Exercise consented glasses speech through private STT and the configured LLM endpoint. Fixture PCM tests do not prove transcription, microphone quality or latency.
- Disconnect/restart once under supervision; verify genuine reconciliation without resubmission. Missing broker history is not evidence that a mutation never happened.

## 8. Backups, upgrades and troubleshooting

The `app_data` Docker volume owns trading/news SQLite state, WAL and dedup history in Compose; the existing systemd installation uses `/var/lib/seethrough`. Preserve the matching configuration/encryption key separately. **Never run `down -v` on production data.** Take a consistent SQLite backup with its backup API or stop the app before copying state; copying only a live main file can omit WAL transactions. Protect backups like credentials.

Disable cron and stop ingress before upgrades. Shutdown closes audio/WebSockets, drains owned broker work, releases adapters and closes SQLite. Startup expires reviews and reconciles nonterminal operations. UNKNOWN writes and sends are investigated, never replayed automatically.

| Symptom                            | Next action                                                                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website loads but glasses do not   | Open `/g2/` through Even App, not a normal browser; verify exact HTTPS origin, whitelist, CORS and SDK version.                                                                                          |
| Account unavailable                | Check demo-issued credentials, the matching `global-demo`/`eea-demo` profile, IP restrictions and real permissions. Error 50119 can indicate the wrong regional endpoint. No sample balance is expected. |
| Model setup error                  | Verify the one configured endpoint/model/key and its read-only tool probe; do not switch providers silently.                                                                                             |
| STT unavailable                    | Verify private routing, installed exact model and actual transcription endpoint before microphone acceptance.                                                                                            |
| News stays disabled                | Check real owner-chat pairing, separate subscription, scheduler flag/token, source allowlist and provider access.                                                                                        |
| Beta expired / not on glasses menu | Both build tag Beta and tester status Active are required.                                                                                                                                               |
| Mutation or message is UNKNOWN     | Reconcile actual provider facts. Do not create a replacement operation or resend.                                                                                                                        |

Keep sanitized evidence of checks and remaining access requirements. No claim of live broker fills, Telegram delivery, VPS deployment or physical G2 acceptance follows from source changes alone.
