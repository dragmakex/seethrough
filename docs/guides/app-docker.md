# Ubuntu VPS deployment

The single maintained operator guide is [SeeThrough backend setup](../../public/BACKEND_SETUP.md), served by the deployed informational website at `/BACKEND_SETUP.md`.

It covers the exact server-only environment variables, protected credential files, Ubuntu/Docker/Caddy startup, private STT and IBKR PAPER Gateway, `/g2/` SDK assets, package/Beta installation, initial device pairing, independent Telegram news consent and minute cron, acceptance evidence, backups and shutdown.

The public website is informational only. Operational UI is on the glasses and in the separate news chat; the required Even App webview only handles setup/status. There is no browser trading companion. Model/STT/broker policy and durable state remain backend-only.

Supporting files remain `infra/app/{compose.yaml,compose.broker.yaml,Caddyfile,news.cron}`, `infra/stt/compose.yaml`, `infra/ibkr/compose.yaml` and the root `Dockerfile`. Source/build checks do not establish deployment or live provider acceptance; see [platform evidence](../platform.md) and [IBKR-specific constraints](../ibkr.md).
