import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  Instrument,
  Intent,
  Quote,
} from "../../../packages/contracts/src/broker"
import { PlatformError } from "../../../packages/contracts/src/errors"
import {
  NewsInterestProfile,
  NewsInterestUpdate,
  NewsSubscription,
  NewsSubscriptionUpdate,
} from "../../../packages/contracts/src/news-profile"
import {
  AssistantResponse,
  OkxConnectionRequest,
  OperationReceipt,
  PlatformState,
  Review,
} from "../../../packages/contracts/src/platform"
import { HistoryData } from "../../../packages/contracts/src/research"

const NewsPair = Schema.Struct({
  code: Schema.String,
  url: Schema.String.check(
    Schema.isPattern(/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$/),
  ),
  expiresAt: Schema.Number,
})
const NewsWhy = Schema.Struct({
  reason: Schema.String,
  evidenceIds: Schema.Array(Schema.String),
  correctionOf: Schema.NullOr(Schema.String),
})

const strict = { onExcessProperty: "error" } as const
const PairResponse = Schema.Struct({
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
})
const OkxConnectionResponse = Schema.Struct({
  token: Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  ),
})
const OkResponse = Schema.Struct({ ok: Schema.Literal(true) })
export const ServerEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("state"),
    seq: Schema.Number,
    requestId: Schema.NullOr(Schema.String),
    serverAt: Schema.Number,
    state: PlatformState,
  }),
  Schema.Struct({
    type: Schema.Literal("transcript"),
    requestId: Schema.String,
    text: Schema.String.check(Schema.isMaxLength(4000)),
  }),
  Schema.Struct({
    type: Schema.Literal("result"),
    requestId: Schema.String,
    result: AssistantResponse,
  }),
  Schema.Struct({
    type: Schema.Literal("voice.status"),
    requestId: Schema.String,
    status: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    requestId: Schema.NullOr(Schema.String),
    code: Schema.String,
    message: Schema.String,
  }),
])
export type ServerEvent = typeof ServerEvent.Type

export function apiOrigin(
  value: string | undefined,
  development = false,
): string {
  if (!value) {
    throw new Error(
      "VITE_API_BASE_URL is required; configure the public backend origin",
    )
  }
  const url = new URL(value)
  const loopback = development
    && url.protocol === "http:"
    && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (
    (!loopback && url.protocol !== "https:") || url.username || url
      .password || url
        .pathname !== "/" || url
      .search || url
      .hash
  ) {
    throw new Error(
      "API base must be one HTTPS origin (development permits HTTP loopback)",
    )
  }
  return url.origin
}

/** Browser-only HTTP boundary; all wire values pass canonical Effect decoders. */
export class G2Api {
  private token: string | null
  constructor(
    readonly origin: string,
    readonly storage: Storage,
    readonly onUnauthorized: () => void,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    this.token = storage.getItem("see-through.session")
  }
  get sessionToken(): string | null {
    return this.token
  }
  clearSession(notify = true): void {
    const hadSession = this.token !== null
    this.token = null
    this.storage.removeItem("see-through.session")
    if (hadSession && notify) this.onUnauthorized()
  }
  revokeSession(): Effect.Effect<void, PlatformError> {
    return Effect.suspend(() => {
      const token = this.token
      if (!this.token) return Effect.void
      const clearRevokedSession = Effect.sync(() => {
        if (this.token === token) this.clearSession(false)
      })
      return this
        .request(
          "/v1/session",
          value => Schema.decodeUnknownSync(OkResponse)(value, strict),
          {
            method: "DELETE",
          },
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(() =>
            new PlatformError({
              code: "REVOCATION_UNCONFIRMED",
              message:
                "Session forgotten on this device; remote revocation could not be confirmed.",
            })
          ),
          Effect.ensuring(clearRevokedSession),
        )
    })
  }
  request<A>(
    path: string,
    decode: (value: unknown) => A,
    init: RequestInit = {},
  ): Effect.Effect<A, PlatformError> {
    return Effect.tryPromise({
      try: async signal => {
        const token = this.token
        const headers = new Headers(init.headers)
        headers.set("Content-Type", "application/json")
        if (token) headers.set("Authorization", `Bearer ${token}`)
        const fetcher = this.fetcher
        const response = await fetcher(`${this.origin}${path}`, {
          ...init,
          headers,
          signal,
        })
        if (response.status === 401 && this.token === token) this.clearSession()
        const text = await response.text()
        if (text.length > 2_000_000) {
          throw new PlatformError({
            code: "PROTOCOL",
            message: "API response exceeded its bound",
          })
        }
        const body: unknown = text ? JSON.parse(text) : null
        if (!response.ok) {
          const failure = Schema.decodeUnknownSync(
            Schema.Struct({ code: Schema.String, message: Schema.String }),
          )(body, strict)
          throw new PlatformError(failure)
        }
        return decode(body)
      },
      catch: error =>
        error instanceof PlatformError
          ? error
          : new PlatformError({
            code: "TRANSPORT",
            message: error instanceof Error
              ? error.message
              : "API request failed",
          }),
    })
  }
  pair(code: string): Effect.Effect<void, PlatformError> {
    return Effect.map(
      this.request("/v1/pair", value =>
        Schema
          .decodeUnknownSync(PairResponse)(value, strict), {
        method: "POST",
        body: JSON.stringify({ code }),
      }),
      response => {
        this.token = response.token
        this.storage.setItem("see-through.session", response.token)
      },
    )
  }
  connectOkx(
    credentials: OkxConnectionRequest,
  ): Effect.Effect<void, PlatformError> {
    return Effect.gen({ self: this }, function*() {
      const request = yield* Effect.try({
        try: () =>
          Schema.decodeUnknownSync(OkxConnectionRequest)(credentials, strict),
        catch: () =>
          new PlatformError({
            code: "VALIDATION",
            message: "Enter your own OKX demo credentials",
          }),
      })
      const response = yield* this
        .request(
          "/v1/connect/okx",
          value =>
            Schema.decodeUnknownSync(OkxConnectionResponse)(value, strict),
          {
            method: "POST",
            body: JSON
              .stringify(request),
          },
        )
        .pipe(Effect.mapError(error =>
          new PlatformError({
            code: ["SETUP", "RATE_LIMIT", "ACCOUNT_LIMIT", "PERMISSION", "TRANSPORT"]
                .includes(error.code)
              ? error.code
              : "CONNECTION_FAILED",
            message:
              "Could not connect your OKX demo account. Check your credentials and try again.",
          })
        ))
      this.token = response.token
      this.storage.setItem("see-through.session", response.token)
    })
  }
  snapshot(): Effect.Effect<PlatformState, PlatformError> {
    return this.request(
      "/v1/state",
      value => Schema.decodeUnknownSync(PlatformState)(value, strict),
    )
  }
  intent(
    text: string,
    venue: string,
    requestId: string,
  ): Effect.Effect<AssistantResponse, PlatformError> {
    return this.request(
      "/v1/intents",
      value => Schema.decodeUnknownSync(AssistantResponse)(value, strict),
      { method: "POST", body: JSON.stringify({ text, venue, requestId }) },
    )
  }
  propose(intent: Intent): Effect.Effect<Review, PlatformError> {
    return this.request(
      "/v1/proposals",
      value => Schema.decodeUnknownSync(Review)(value, strict),
      { method: "POST", body: JSON.stringify(intent) },
    )
  }
  confirm(
    review: Review,
    idempotencyKey: string,
  ): Effect.Effect<OperationReceipt, PlatformError> {
    return this.request(
      `/v1/proposals/${encodeURIComponent(review.id)}/confirm`,
      value => Schema.decodeUnknownSync(OperationReceipt)(value, strict),
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          token: review.token,
          ticketHash: review.ticketHash,
        }),
      },
    )
  }
  reject(id: string): Effect.Effect<unknown, PlatformError> {
    return this.request(
      `/v1/proposals/${encodeURIComponent(id)}/reject`,
      value => Schema.decodeUnknownSync(OkResponse)(value, strict),
      { method: "POST", body: "{}" },
    )
  }
  deleteAlert(id: string): Effect.Effect<unknown, PlatformError> {
    return this.request(
      `/v1/alerts/${encodeURIComponent(id)}`,
      value => Schema.decodeUnknownSync(OkResponse)(value, strict),
      { method: "DELETE" },
    )
  }
  quote(instrument: Instrument): Effect.Effect<Quote, PlatformError> {
    return this.request(
      `/v1/quote?${new URLSearchParams({
        venue: instrument.venue,
        instrumentId: instrument.id,
      })}`,
      value => Schema.decodeUnknownSync(Quote)(value, strict),
    )
  }
  history(
    instrument: Instrument,
    range: string,
    interval: string,
  ): Effect.Effect<HistoryData, PlatformError> {
    return this.request(
      `/v1/history?${new URLSearchParams({
        venue: instrument.venue,
        instrumentId: instrument.id,
        range,
        interval,
      })}`,
      value => Schema.decodeUnknownSync(HistoryData)(value, strict),
    )
  }
  receipt(id: string): Effect.Effect<OperationReceipt, PlatformError> {
    return this.request(
      `/v1/orders/${encodeURIComponent(id)}`,
      value => Schema.decodeUnknownSync(OperationReceipt)(value, strict),
    )
  }
  newsSubscription(): Effect.Effect<NewsSubscription, PlatformError> {
    return this.request(
      "/v1/news/subscription",
      value => Schema.decodeUnknownSync(NewsSubscription)(value, strict),
    )
  }
  updateNewsSubscription(
    update: typeof NewsSubscriptionUpdate.Type,
  ): Effect.Effect<NewsSubscription, PlatformError> {
    return this.request(
      "/v1/news/subscription",
      value => Schema.decodeUnknownSync(NewsSubscription)(value, strict),
      {
        method: "PUT",
        body: JSON.stringify(
          Schema.decodeUnknownSync(NewsSubscriptionUpdate)(update, strict),
        ),
      },
    )
  }
  newsProfile(): Effect.Effect<NewsInterestProfile, PlatformError> {
    return this.request(
      "/v1/news/interests",
      value => Schema.decodeUnknownSync(NewsInterestProfile)(value, strict),
    )
  }
  updateNewsProfile(
    update: typeof NewsInterestUpdate.Type,
  ): Effect.Effect<NewsInterestProfile, PlatformError> {
    return this.request(
      "/v1/news/interests",
      value => Schema.decodeUnknownSync(NewsInterestProfile)(value, strict),
      {
        method: "PUT",
        body: JSON.stringify(
          Schema.decodeUnknownSync(NewsInterestUpdate)(update, strict),
        ),
      },
    )
  }
  resetNewsInference(): Effect.Effect<NewsInterestProfile, PlatformError> {
    return this.request(
      "/v1/news/interests",
      value => Schema.decodeUnknownSync(NewsInterestProfile)(value, strict),
      { method: "DELETE" },
    )
  }
  pairNews(): Effect.Effect<typeof NewsPair.Type, PlatformError> {
    return this.request(
      "/v1/news/subscription/pair",
      value => Schema.decodeUnknownSync(NewsPair)(value, strict),
      { method: "POST", body: "{}" },
    )
  }
  whyNews(id: string): Effect.Effect<typeof NewsWhy.Type, PlatformError> {
    return this.request(
      `/v1/news/${encodeURIComponent(id)}/why`,
      value => Schema.decodeUnknownSync(NewsWhy)(value, strict),
    )
  }
  readNews(
    id: string,
    deviceId: string,
  ): Effect.Effect<unknown, PlatformError> {
    return this.request(
      `/v1/news/${encodeURIComponent(id)}/read`,
      value => Schema.decodeUnknownSync(OkResponse)(value, strict),
      { method: "POST", body: JSON.stringify({ deviceId }) },
    )
  }
  newsReads(
    deviceId: string,
  ): Effect.Effect<
    ReadonlyArray<{ readonly newsId: string; readonly readAt: number }>,
    PlatformError
  > {
    return this.request(
      `/v1/news/reads?${new URLSearchParams({ deviceId })}`,
      value =>
        Schema.decodeUnknownSync(Schema.Array(Schema
          .Struct({ newsId: Schema.String, readAt: Schema.Number })))(
            value,
            strict,
          ),
    )
  }
  notifyNews(id: string): Effect.Effect<unknown, PlatformError> {
    return this.request(
      `/v1/news/${encodeURIComponent(id)}/notify`,
      value => Schema.decodeUnknownSync(OkResponse)(value, strict),
      { method: "POST", body: "{}" },
    )
  }
}

/** One authenticated socket, bounded PCM queue; reconnects reload state, never writes/audio. */
export class EventConnection {
  private socket: WebSocket | null = null
  private reconnectTimer: number | undefined
  private active = false
  private authenticated = false
  private attempt = 0
  private seq = -1
  constructor(
    private readonly api: G2Api,
    private readonly onEvent: (event: ServerEvent) => void,
    private readonly onStatus: (connected: boolean) => void,
    private readonly onError: (message: string) => void,
  ) {}
  get ready(): boolean {
    return this.authenticated && this.socket?.readyState === WebSocket.OPEN
  }
  connect(): void {
    this.active = true
    if (this.socket || !this.api.sessionToken) return
    const socket = new WebSocket(
      `${this.api.origin.replace(/^http/, "ws")}/v1/events`,
    )
    this.socket = socket
    this.authenticated = false
    this.seq = -1
    const authDeadline = setTimeout(() => {
      if (!this.authenticated) socket.close(1000, "Authentication timed out")
    }, 10_000)
    socket.onopen = () =>
      socket.send(
        JSON.stringify({ type: "auth", token: this.api.sessionToken }),
      )
    socket.onmessage = message => {
      if (this.socket !== socket) return
      try {
        if (
          typeof message.data !== "string" || message.data.length > 2_000_000
        ) throw new Error("Invalid server event frame")
        const event = Schema.decodeUnknownSync(ServerEvent)(
          JSON.parse(message.data) as unknown,
          strict,
        )
        if (event.type === "error" && event.code === "AUTH_REQUIRED") {
          this.api.clearSession()
          this.disconnect()
          return
        }
        if (event.type === "state") {
          if (event.seq <= this.seq) return
          this.seq = event.seq
          if (!this.authenticated) {
            this.authenticated = true
            this.attempt = 0
            clearTimeout(authDeadline)
            this.onStatus(true)
          }
        } else if (!this.authenticated) {
          throw new Error("Server sent data before authentication")
        }
        console.debug("SeeThrough server event", JSON.stringify({
          type: event.type,
          ...(event.type === "voice.status"
            ? { status: event.status }
            : event.type === "error"
            ? { code: event.code }
            : event.type === "result"
            ? { kind: event.result.kind }
            : {}),
        }))
        this.onEvent(event)
      } catch (error) {
        this.onError(error instanceof Error ? error.message : "Invalid event")
        socket.close(1002, "Invalid protocol")
      }
    }
    socket.onerror = () =>
      this.onError("Event connection failed; incomplete speech discarded")
    socket.onclose = () => {
      clearTimeout(authDeadline)
      if (this.socket !== socket) return
      this.socket = null
      this.authenticated = false
      this.onStatus(false)
      if (this.active && this.api.sessionToken) {
        const delay = Math.min(30_000, 500 * 2 ** Math.min(this.attempt++, 6))
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = undefined
          this.connect()
        }, delay)
      }
    }
  }
  selectVenue(venue: string): void {
    if (!this.ready || !this.socket) {
      throw new Error("Authenticated connection unavailable")
    }
    this.socket.send(JSON.stringify({ type: "venue.select", venue }))
  }
  control(
    message: {
      type: "voice.start"
      requestId: string
      sampleRate: 16000
      channels: 1
      format: "s16le"
    } | { type: "voice.end" | "voice.cancel"; requestId: string },
  ): void {
    console.debug("SeeThrough voice control", message.type)
    if (!this.ready || !this.socket) {
      throw new Error("Authenticated voice connection unavailable")
    }
    this.socket.send(JSON.stringify(message))
  }
  pcm(frame: Uint8Array): void {
    if (
      !this.ready || !this.socket || this
              .socket
              .bufferedAmount + frame.byteLength > 65_536
    ) throw new Error("Voice stream interrupted by backpressure")
    this.socket.send(frame)
  }
  disconnect(): void {
    this.active = false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    const socket = this.socket
    this.socket = null
    this.authenticated = false
    socket?.close(1000, "Plugin inactive")
    this.onStatus(false)
  }
}
