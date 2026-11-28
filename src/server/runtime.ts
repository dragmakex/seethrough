// Composition-owned prompt files and SQLite paths are read before serving requests.
/** @effect-diagnostics nodeBuiltinImport:skip-file */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  createAdapter as createIbkr,
  createMarketData as createIbkrMarket,
  createSqliteIbkrStore,
} from "../../packages/connectors/ibkr/src/index"
import {
  createAdapter as createOkx,
  createMarketData as createOkxMarket,
  createUsdConversion,
} from "../../packages/connectors/okx/src/index"
import type {
  BrokerAdapter,
  Instrument,
  InstrumentRef,
} from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import {
  type NewsAsset,
  NewsSubscription,
} from "../../packages/contracts/src/news-profile"
import type {
  MarketDataService,
  Presentation,
} from "../../packages/contracts/src/research"
import { createApplication } from "./application"
import { createAuthentication } from "./auth"
import { createEvents, type EventsAdapter } from "./events"
import { createHttpApi } from "./http"
import { createModel } from "./model"
import { createNews, NewsError, newsMigrations } from "./news/service"
import { createPolicy } from "./policy"
import { createResearch } from "./research"
import { createStore, type TradingStore } from "./store"
import { createStt } from "./stt"

export interface RuntimeResources {
  readonly events: EventsAdapter
  readonly handler: (request: Request) => Promise<Response>
  readonly origins: ReadonlySet<string>
  readonly source: WeakMap<Request, string>
  readonly pairing: { code: string; expiresAt: number }
  tick(): Effect.Effect<void, PlatformError>
}
export class PlatformRuntime
  extends Context.Service<PlatformRuntime, RuntimeResources>()(
    "see-through/PlatformRuntime",
  )
{}
const platformFailure = (error: { code: string; message: string }) =>
  new PlatformError({ code: error.code, message: error.message })
// Effect factories stay at module scope so the composition gen keeps one top-level generator.
type NewsRuntime = ReturnType<typeof createNews>
const resolveNewsAssets = (
  brokers: ReadonlyMap<string, BrokerAdapter>,
  refs: readonly InstrumentRef[],
) =>
  Effect.gen(function*() {
    const assets: NewsAsset[] = []
    for (const ref of refs) {
      const broker = brokers.get(ref.venue)
      if (!broker) {
        return yield* new NewsError({
          code: "NEWS_SCOPE",
          message: "Unsupported news asset venue",
        })
      }
      const results = yield* broker
        .search({ text: ref.id, limit: 50 })
        .pipe(
          Effect.mapError(error =>
            new NewsError({ code: error.code, message: error.message })
          ),
        )
      const exact = results
        .filter(item => item.id === ref.id && item.venue === ref.venue)
      if (exact.length !== 1) {
        return yield* new NewsError({
          code: "NEWS_SCOPE",
          message: "News asset is not an exact qualified instrument",
        })
      }
      let instrument: Instrument = exact[0]!
      if (instrument.option) {
        const underlying = instrument.option.underlying
        const candidates = yield* broker
          .search({ text: underlying, limit: 50 })
          .pipe(
            Effect.mapError(error =>
              new NewsError({ code: error.code, message: error.message })
            ),
          )
        const qualified = candidates.filter(item =>
          item.kind !== "option"
          && (item.id === underlying || item.symbol === underlying)
        )
        if (qualified.length !== 1) {
          return yield* new NewsError({
            code: "NEWS_SCOPE",
            message:
              "Option underlying news identity is ambiguous; add an exact underlying watchlist asset",
          })
        }
        instrument = qualified[0]!
      }
      const asset: NewsAsset = {
        id: `${instrument.venue}:${instrument.id}`,
        instrument: { venue: instrument.venue, id: instrument.id },
        label: instrument.symbol,
        aliases: [instrument.symbol, instrument.name],
      }
      if (!assets.some(item => item.id === asset.id)) assets.push(asset)
    }
    return assets
  })
const newsHoldings = (
  brokers: ReadonlyMap<string, BrokerAdapter>,
  resolve: (
    refs: readonly InstrumentRef[],
  ) => Effect.Effect<NewsAsset[], NewsError>,
  now: () => number,
) =>
  Effect.gen(function*() {
    const refs: InstrumentRef[] = []
    for (const broker of brokers.values()) {
      const positions = yield* broker.positions().pipe(
        Effect.mapError(error =>
          new NewsError({ code: error.code, message: error.message })
        ),
      )
      for (const position of positions) {
        if (
          !position.quantity.startsWith("-")
          && !/^0(?:\.0+)?$/.test(position.quantity)
        ) refs.push(position.instrument)
      }
    }
    return { assets: yield* resolve(refs), verifiedAt: now() }
  })
const recordResearchEvidence = (
  news: NewsRuntime,
  resolveAssets: (
    refs: readonly InstrumentRef[],
  ) => Effect.Effect<NewsAsset[], NewsError>,
  now: () => number,
  setupErrors: Map<string, string>,
  sessionId: string,
  presentation: Presentation,
) =>
  Effect
    .gen(function*() {
      const subscription = yield* news
        .handle(sessionId, "/v1/news/subscription", "GET", {})
        .pipe(Effect.flatMap(value =>
          Effect.try({
            try: () =>
              Schema.decodeUnknownSync(NewsSubscription)(value, {
                onExcessProperty: "error",
              }),
            catch: () =>
              new PlatformError({
                code: "NEWS_SCHEMA",
                message: "News consent state is invalid",
              }),
          })
        ))
      if (!subscription.enabled || !subscription.researchConsent) return
      const refs = presentation.kind === "summary"
        ? presentation.datasets.flatMap(dataset => dataset.instruments)
        : presentation.kind === "chart"
        ? [presentation.dataset.instrument]
        : presentation.dataset.items.map(item => item.instrument)
      if (!refs.length) return
      const assets = yield* resolveAssets(refs.slice(0, 10))
      yield* news.recordResearchEvidence(sessionId, {
        id: presentation.requestId,
        topicId: `research:${presentation.kind}`,
        assetIds: assets.map(asset => asset.id),
        observedAt: now(),
      })
    })
    .pipe(
      Effect.mapError(platformFailure),
      Effect.catch(error =>
        Effect.sync(() => {
          setupErrors.set("news-profile", error.message)
        })
      ),
    )
export const makeRuntime = (
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<RuntimeResources, PlatformError, Scope.Scope> =>
  Effect.gen(function*() {
    const now = Date.now, id = randomUUID
    const openStore = Effect.try({
      try: () => createStore(join(env.DATA_DIR || "./data", "trading.sqlite")),
      catch: () =>
        new PlatformError({
          code: "STORAGE",
          message: "Unable to open owner-only trading SQLite database",
        }),
    })
    const store: TradingStore = yield* Effect.acquireRelease(
      openStore,
      resource => Effect.sync(() => resource.close()),
    )
    yield* store.attempt(store.recover)
    const auth = createAuthentication(store, now, id)
    const setupErrors = new Map<string, string>()
    const okxConfig = {
      profile: "global-demo" as const,
      apiKey: env.OKX_API_KEY ?? "",
      secretKey: env.OKX_API_SECRET ?? "",
      passphrase: env.OKX_API_PASSPHRASE ?? "",
    }
    if (env.OKX_PROFILE && env.OKX_PROFILE !== "global-demo") {
      return yield* new PlatformError({
        code: "SETUP",
        message: "Only the reviewed global-demo OKX profile is supported",
      })
    }
    const okx = createOkx(okxConfig)
    const ibkrConfig = {
      host: env.IBKR_HOST || "127.0.0.1",
      port: Number(env.IBKR_PORT || 4002),
      clientId: Number(env.IBKR_CLIENT_ID || 17),
      accountId: env.IBKR_ACCOUNT ?? "",
      paperVerified: env.IBKR_PAPER_VERIFIED === "true",
      readWriteVerified: env.IBKR_READ_WRITE_VERIFIED === "true",
    }
    const ibkrDependencies = createSqliteIbkrStore(store.db, {
      accountId: ibkrConfig.accountId,
      clientId: ibkrConfig.clientId,
    })
    const ibkr = createIbkr(ibkrConfig, ibkrDependencies)
    const brokers: ReadonlyMap<string, BrokerAdapter> = new Map([["okx", okx], [
      "ibkr",
      ibkr,
    ]])
    for (const [venue, broker] of brokers) {
      const registered = Effect.succeed(broker)
      yield* Effect.acquireRelease(
        registered,
        value => value.disconnect().pipe(Effect.catch(() => Effect.void)),
      )
      yield* broker.connect().pipe(Effect.catch(error =>
        Effect.sync(() => {
          setupErrors.set(venue, error.message)
        })
      ))
    }
    const markets: ReadonlyMap<string, MarketDataService> = new Map([[
      "okx",
      createOkxMarket(okxConfig),
    ], ["ibkr", createIbkrMarket(ibkrConfig, ibkrDependencies)]])
    const conversion = createUsdConversion(okxConfig)
    const policy = createPolicy({
      store,
      brokers,
      now,
      id,
      token: () => randomBytes(32).toString("base64url"),
      usdValue: (venue, money) =>
        money.currency === "USD"
          ? Effect.succeed(money)
          : venue === "okx"
          ? conversion(money).pipe(Effect.mapError(platformFailure))
          : Effect.fail(
            new PlatformError({
              code: "NO_DATA",
              message:
                "Verified USD conversion for this premium currency is unavailable",
            }),
          ),
    })
    yield* policy.reconcile()
    const configuredModel = createModel({
      baseUrl: env.SWISSAI_BASE_URL ?? "",
      apiKey: env.SWISSAI_API_KEY ?? "",
      model: env.SWISSAI_MODEL ?? "",
    })
    let modelReady = false
    if (env.SWISSAI_BASE_URL && env.SWISSAI_API_KEY && env.SWISSAI_MODEL) {
      if (configuredModel.probe) {
        yield* configuredModel.probe().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              modelReady = true
            })
          ),
          Effect.catch(error =>
            Effect.sync(() => {
              setupErrors.set("swissai", error.message)
            })
          ),
        )
      }
    } else {setupErrors.set(
        "swissai",
        "Configure SWISSAI_BASE_URL, SWISSAI_API_KEY and SWISSAI_MODEL",
      )}
    const model = {
      complete: (...args: Parameters<typeof configuredModel.complete>) =>
        modelReady
          ? configuredModel.complete(...args)
          : Effect.fail(
            new PlatformError({
              code: "MODEL_SETUP",
              message:
                "Configured model must pass the read-only tool compatibility probe",
            }),
          ),
    }
    const resolveAssets = (refs: readonly InstrumentRef[]) =>
      resolveNewsAssets(brokers, refs)
    yield* store.attempt(() => {
      // The news schema history table must exist before its version read on a fresh database.
      store.db.exec(
        "CREATE TABLE IF NOT EXISTS news_migrations(version INTEGER PRIMARY KEY)",
      )
      const applied = new Set(
        store
          .db
          .query<{ version: number }, []>("SELECT version FROM news_migrations")
          .all()
          .map(row => row.version),
      )
      for (const migration of newsMigrations) {
        if (applied.has(migration.version)) continue
        store.db.transaction(() => {
          store.db.exec(migration.sql)
          store.db.query("INSERT INTO news_migrations(version) VALUES(?)").run(
            migration.version,
          )
        })()
      }
    })
    const newsPrompt = yield* Effect.try({
      try: () => readFileSync("prompts/NEWS.md", "utf8"),
      catch: () =>
        new PlatformError({
          code: "SETUP",
          message: "News runtime prompt is missing",
        }),
    })
    const news = createNews({
      db: store.db,
      now,
      id,
      model,
      prompt: newsPrompt,
      config: {
        cronToken: env.NEWS_ENABLED === "true" ? env.NEWS_CRON_TOKEN ?? "" : "",
        braveKey: env.BRAVE_SEARCH_API_KEY ?? "",
        sourceHosts: (env.NEWS_SOURCE_HOSTS ?? "")
          .split(",")
          .map(value => value.trim())
          .filter(Boolean),
        telegramToken: env.TELEGRAM_BOT_TOKEN ?? "",
        telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET ?? "",
        telegramOwnerId: env.TELEGRAM_OWNER_USER_ID ?? "",
        telegramBotUsername: env.TELEGRAM_BOT_USERNAME ?? "",
      },
      authorize: sessionId =>
        auth.authorize(sessionId).pipe(
          Effect.mapError(error =>
            new NewsError({ code: error.code, message: error.message })
          ),
        ),
      resolveAssets,
      holdings: () => newsHoldings(brokers, resolveAssets, now),
    })
    const prompt = yield* Effect.try({
      try: () => readFileSync("prompts/TRADER.md", "utf8"),
      catch: () =>
        new PlatformError({
          code: "SETUP",
          message: "Trader runtime prompt is missing",
        }),
    })
    const research = createResearch({
      brokers,
      markets,
      model,
      propose: policy.propose,
      setAlert: policy.setAlert,
      searchNews: news.searchNews,
      now,
      runtimePrompt: prompt,
    })
    const app = createApplication({
      auth,
      policy,
      brokers,
      now,
      setupErrors,
      assistant: research,
      inbox: sessionId =>
        news.inbox(sessionId).pipe(Effect.mapError(platformFailure)),
      recordResearch: (sessionId, presentation) =>
        recordResearchEvidence(
          news,
          resolveAssets,
          now,
          setupErrors,
          sessionId,
          presentation,
        ),
    })
    const stt = createStt({
      baseUrl: env.STT_BASE_URL ?? "",
      model: env.STT_MODEL ?? "",
      ...(env.STT_API_KEY ? { apiKey: env.STT_API_KEY } : {}),
    })
    if (!env.STT_BASE_URL || !env.STT_MODEL) {
      setupErrors.set("stt", "Configure private STT_BASE_URL and STT_MODEL")
    }
    const origins = new Set(
      (env.CORS_ORIGINS
        || env.PUBLIC_ORIGIN
        || "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173")
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean),
    )
    if (
      env.NODE_ENV === "production" && (!env.PUBLIC_ORIGIN || [...origins]
        .some(origin => !origin.startsWith("https://")))
    ) {
      return yield* new PlatformError({
        code: "SETUP",
        message: "Production requires exact HTTPS PUBLIC_ORIGIN/CORS_ORIGINS",
      })
    }
    const source = new WeakMap<Request, string>()
    const http = createHttpApi({
      app,
      markets,
      news,
      origins,
      source: request => source.get(request) ?? "unknown",
    })
    const disposeHttp = Effect.succeed(http)
    yield* Effect.acquireRelease(
      disposeHttp,
      value => Effect.promise(() => value.dispose()),
    )
    const events = createEvents(app, stt)
    const closeEvents = Effect.succeed(events)
    yield* Effect.acquireRelease(
      closeEvents,
      value => Effect.sync(() => value.close()),
    )
    const pairing = yield* auth.issuePairing()
    return {
      handler: http.handler,
      events,
      origins,
      source,
      pairing,
      tick: () => {
        const alerts = policy.evaluateAlerts()
        const refreshed = Effect.promise(() => events.refresh())
        return policy.reconcile().pipe(
          Effect.andThen(alerts),
          Effect.andThen(refreshed),
        )
      },
    }
  })
export const runtimeLayer = (
  env: Readonly<Record<string, string | undefined>>,
) => Layer.effect(PlatformRuntime, makeRuntime(env))
