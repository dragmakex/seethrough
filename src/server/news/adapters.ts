import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { NewsItem } from "../../../packages/contracts/src/telegram"
import { encodeJson, parseJson } from "../json"
import {
  Candidate,
  canonicalUrl,
  digest,
  type NewsError,
  newsFailure,
} from "./policy"

export interface NewsConfig {
  cronToken: string
  braveKey: string
  sourceHosts: readonly string[]
  telegramToken: string
  telegramWebhookSecret: string
  telegramOwnerId: string
  telegramBotUsername: string
  personalAccount?: boolean
  pairingPrefix?: string
}
const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
const plain = (value: string, max: number) =>
  value
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll(
      // oxlint-disable-next-line no-control-regex -- control characters are exactly what this sanitizer strips
      /[\u0000-\u001f]/g,
      " ",
    )
    .trim()
    .slice(
      0,
      max,
    )
export interface SendOutcome {
  status: "sent" | "rejected" | "retry" | "unknown"
  messageId: number | null
  retryAfter: number | null
}
export type NewsFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

/** All Promise work is confined to cancellable fetch adapters. No arbitrary source fetching. */
export function createNewsAdapters(
  config: NewsConfig,
  fetcher: NewsFetch,
  now: () => number,
) {
  const request = (url: string, init: RequestInit) =>
    Effect
      .tryPromise({
        // Native streaming fetch is the bounded, abortable provider transport boundary.
        // @effect-diagnostics-next-line asyncFunction:off
        try: async signal => {
          const response = await fetcher(url, {
            ...init,
            signal,
            redirect: "error",
          })
          const length = Number(response.headers.get("content-length") ?? 0)
          if (length > 256_000) {
            throw newsFailure(
              "PROVIDER_RESPONSE",
              "News provider response exceeded limit",
            )
          }
          const reader = response.body?.getReader()
          if (!reader) {
            throw newsFailure(
              "PROVIDER_RESPONSE",
              "News provider returned no response",
            )
          }
          const chunks: Uint8Array[] = []
          let size = 0
          try {
            while (true) {
              const part = await reader.read()
              if (part.done) break
              size += part.value.byteLength
              if (size > 256_000) {
                throw newsFailure(
                  "PROVIDER_RESPONSE",
                  "News provider response exceeded limit",
                )
              }
              chunks.push(part.value)
            }
          } finally {
            await reader.cancel()
          }
          const bytes = new Uint8Array(size)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          return {
            status: response.status,
            json: parseJson(new TextDecoder().decode(bytes)),
          }
        },
        catch: () =>
          newsFailure("PROVIDER_FAILURE", "News provider request failed"),
      })
      .pipe(
        Effect.timeout("8 seconds"),
        Effect.mapError(() =>
          newsFailure(
            "PROVIDER_FAILURE",
            "News provider request failed or timed out",
          )
        ),
      )
  const search = (query: string, assetIds: readonly string[]) =>
    Effect.gen(function*() {
      if (!config.braveKey || config.sourceHosts.length === 0) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_SETUP",
            "Brave key and NEWS_SOURCE_HOSTS are required",
          ),
        )
      }
      const url = new URL("https://api.search.brave.com/res/v1/news/search")
      url.searchParams.set("q", query)
      url.searchParams.set("freshness", "pd")
      url.searchParams.set("count", "5")
      url.searchParams.set("text_decorations", "false")
      const response = yield* request(url.toString(), {
        headers: {
          "X-Subscription-Token": config.braveKey,
          Accept: "application/json",
        },
      })
      if (response.status !== 200) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_SEARCH_FAILURE",
            "Brave search rejected the request",
          ),
        )
      }
      const body = object(response.json)
      if (!body || !Array.isArray(body.results)) {
        return yield* Effect.fail(
          newsFailure(
            "NEWS_SEARCH_SCHEMA",
            "Brave returned an invalid news response",
          ),
        )
      }
      const retrievedAt = now(), candidates: Candidate[] = []
      for (const raw of body.results.slice(0, 5)) {
        const row = object(raw)
        if (
          !row || typeof row.url !== "string" || typeof row
              .title !== "string" || typeof row
              .description !== "string"
        ) continue
        const canonical = canonicalUrl(row.url, config.sourceHosts),
          meta = object(row.meta_url)
        const publisher = typeof meta?.hostname === "string"
          ? meta.hostname
          : typeof row.source === "string"
          ? row.source
          : null
        if (!canonical || !publisher) continue
        // Never manufacture publication time from relative age or retrieval time.
        let publishedAt: number | null = null
        if (typeof row.page_age === "string") {
          const parsed = Date.parse(row.page_age)
          if (
            !Number.isFinite(parsed)
            || parsed > retrievedAt
            || parsed < retrievedAt - 86_400_000
          ) continue
          publishedAt = parsed
        }
        const candidate = {
          id: digest(canonical + "|" + assetIds.slice().sort().join(",")),
          providerId: digest(typeof row.id === "string" ? row.id : canonical),
          assetIds: [...assetIds],
          url: canonical,
          publisher: plain(publisher, 256),
          headline: plain(row.title, 160),
          excerpt: plain(row.description, 1200),
          publishedAt,
          retrievedAt,
        }
        if (Schema.is(Candidate)(candidate)) candidates.push(candidate)
      }
      return candidates
    })
  const send = (news: NewsItem, chatId: string) =>
    Effect.gen(function*() {
      if (!config.telegramToken) {
        return {
          status: "rejected",
          messageId: null,
          retryAfter: null,
        } satisfies SendOutcome
      }
      const source = news.sources[0]!
      const text = `${news.headline}\n${news.summary}\nAssets: ${
        news.assets.map(a => `${a.venue}:${a.id}`).join(", ")
      }\n${source.publisher} · ${
        source.publishedAt === null
          ? "Publication time unknown"
          : DateTime.formatIso(DateTime.makeUnsafe(source.publishedAt))
      }\n${source.url}`
      const response = yield* request(
        `https://api.telegram.org/bot${config.telegramToken}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: encodeJson({
            chat_id: chatId,
            text,
            link_preview_options: { is_disabled: true },
            reply_markup: {
              inline_keyboard: [[
                { text: "Mark read", callback_data: `read:${news.id}` },
                { text: "Mute 1 hour", callback_data: "mute:60" },
                { text: "Settings", callback_data: "settings" },
              ]],
            },
          }),
        },
      )
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (response === null) {
        return {
          status: "unknown",
          messageId: null,
          retryAfter: null,
        } satisfies SendOutcome
      }
      const body = object(response.json),
        result = object(body?.result),
        chat = object(result?.chat)
      if (
        body?.ok === true
        && String(chat?.id) === chatId
        && typeof result?.message_id === "number"
        && Number.isSafeInteger(result.message_id)
        && result.message_id > 0
      ) {
        return {
          status: "sent",
          messageId: result.message_id,
          retryAfter: null,
        } satisfies SendOutcome
      }
      // Only an explicit Telegram rejection proves that retry cannot duplicate a send.
      if (body?.ok === false) {
        const parameters = object(body.parameters),
          retry = parameters?.retry_after
        if (
          body.error_code === 429 && typeof retry === "number" && Number
            .isFinite(retry) && retry > 0
        ) {
          return {
            status: "retry",
            messageId: null,
            retryAfter: Math.min(Math.ceil(retry), 86_400),
          } satisfies SendOutcome
        }
        return {
          status: "rejected",
          messageId: null,
          retryAfter: null,
        } satisfies SendOutcome
      }
      return {
        status: "unknown",
        messageId: null,
        retryAfter: null,
      } satisfies SendOutcome
    })
  const answerCallback = (callbackId: string, text: string) =>
    request(
      `https://api.telegram.org/bot${config.telegramToken}/answerCallbackQuery`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: encodeJson({
          callback_query_id: callbackId,
          text: text.slice(0, 200),
        }),
      },
    )
      .pipe(Effect.asVoid)
  return { search, send, answerCallback }
}
export interface NewsAdapters {
  search: (
    query: string,
    assetIds: readonly string[],
  ) => Effect.Effect<Candidate[], NewsError>
  send: (news: NewsItem, chatId: string) => Effect.Effect<SendOutcome, never>
  answerCallback: (
    callbackId: string,
    text: string,
  ) => Effect.Effect<void, NewsError>
}
