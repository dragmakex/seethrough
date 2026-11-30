import {
  AudioInputSource,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk"
import * as Effect from "effect/Effect"
import { PlatformError } from "../../../packages/contracts/src/errors"
import type {
  AssistantResponse,
  OkxConnectionRequest,
  PlatformState,
  Review,
} from "../../../packages/contracts/src/platform"
import type { Presentation } from "../../../packages/contracts/src/research"
import { EventConnection, G2Api, type ServerEvent } from "./api"
import { NativeDisplay } from "./display"
import { canPresentResponse, ReviewSelection, routeInput } from "./input"
import { performNewsOperation } from "./news"
import type { Raster } from "./raster"
import {
  type Action,
  type NativeView,
  nativeView,
  type Page,
  pages,
  presentationRaster,
  reviewTerms,
} from "./views"
import { NativeVoice, type VoicePhase } from "./voice"

export interface CompanionStatus {
  readonly connected: boolean
  readonly paired: boolean
  readonly nativeReady: boolean
  readonly reviewLocked: boolean
  readonly venue: string
  readonly voice: VoicePhase
  readonly state: PlatformState | null
  readonly message: string
  readonly transcript: string
  readonly newsPairing:
    | { readonly url: string; readonly expiresAt: number }
    | null
}

/** Even App hosts the SDK; all daily operations are native glasses actions. */
export class LensRuntime {
  private state: PlatformState | null = null
  private stateSequence = -1
  private serverClockOffset = 0
  private connectionEpoch = 0
  private page: Page = { kind: "session", offset: 0 }
  private stack: Page[] = []
  private selectedIndex = 0
  private view: NativeView | null = null
  private review: ReviewSelection | null = null
  private venue = "auto"
  private active = true
  private connected = false
  private voiceSource = AudioInputSource.Glasses
  private nativeReady = false
  private voicePhase: VoicePhase = "idle"
  private transcript = ""
  private message = "Waiting for native SDK startup"
  private readIds = new Set<string>()
  private newsPairing:
    | { readonly url: string; readonly expiresAt: number }
    | null = null
  private newsPending = false
  private activeRequest: string | null = null
  private voiceGeneration = 0
  private dismissedReview = new Set<string>()
  private seenAlerts = new Set<string>()
  private chartCache = new WeakMap<object, Raster>()
  private countdown: number | undefined
  private unsubscribe: (() => void) | null = null
  readonly connection: EventConnection
  readonly voice: NativeVoice
  readonly display: NativeDisplay

  constructor(
    readonly api: G2Api,
    private readonly bridge: EvenAppBridge,
    private readonly logo: Raster,
    private readonly publish: (status: CompanionStatus) => void,
  ) {
    this.connection = new EventConnection(
      api,
      event => this.event(event),
      connected => {
        this.connected = connected
        this.connectionEpoch++
        if (connected) this.stateSequence = -1
        if (!connected) {
          void this.voice?.stop(true)
          if (this.voicePhase !== "idle") {
            this.voicePhase = "idle"
            this.activeRequest = null
          }
        } else {
          this.restoreVenue()
          void this.snapshot()
        }
        this.render()
      },
      message => this.fail(message),
    )
    this.display = new NativeDisplay(bridge, message => {
      this.nativeReady = false
      this.fail(message)
    })
    this.voice = new NativeVoice(
      bridge,
      this.connection,
      (phase, requestId) => {
        if (requestId && requestId !== this.activeRequest) return
        this.voicePhase = phase
        if (phase === "idle" && this.page.kind === "voice") {
          this.activeRequest = null
          this.page = {
            kind: "session",
            offset: 0,
          }
        }
        if (phase !== "idle") {
          this.page = {
            kind: "voice",
            phase,
            transcript: this.transcript,
            microphone: this.voiceSource === AudioInputSource.Phone
              ? "Phone fallback"
              : "Glasses",
          }
        }
        if (requestId && phase !== "idle") this.activeRequest = requestId
        if (phase === "idle") this.restoreVenue()
        this.render()
      },
      message => this.fail(message),
    )
  }

  async start(): Promise<void> {
    this.view = nativeView(this.page, this.context())
    await this.display.start(this.view.frame)
    this.nativeReady = true
    this.message = this.api.sessionToken
      ? "Connecting to backend"
      : "Connect your own OKX demo account in phone setup"
    this.unsubscribe = this.bridge.onEvenHubEvent(event => {
      void this.input(event).catch(error =>
        this.fail(error instanceof Error ? error.message : "Input failed")
      )
    })
    this.countdown = window.setInterval(() => {
      if (this.active && this.page.kind === "review") this.render()
    }, 1000)
    this.connection.connect()
    this.render()
  }

  private context() {
    return {
      paired: !!this.api.sessionToken,
      state: this.state,
      venue: this.venue,
      connected: this.connected,
      logo: this.logo,
      now: Date.now() + this.serverClockOffset,
      reviewPending: this.review?.pending ?? false,
      readIds: this.readIds,
      chart: (presentation: Extract<Presentation, { kind: "chart" }>) => {
        let raster = this.chartCache.get(presentation)
        if (!raster) {
          raster = presentationRaster(presentation)
          this.chartCache.set(presentation, raster)
        }
        return raster
      },
    }
  }

  private render(): void {
    this.publish({
      connected: this.connected,
      paired: !!this.api.sessionToken,
      nativeReady: this.nativeReady,
      reviewLocked: this.review !== null,
      venue: this.venue,
      voice: this.voicePhase,
      state: this.state,
      message: this.message,
      transcript: this.transcript,
      newsPairing: this.newsPairing,
    })
    if (!this.active || !this.nativeReady) return
    try {
      const next = nativeView(this.page, this.context())
      if (
        JSON.stringify(next.frame.choices) !== JSON
          .stringify(this.view?.frame.choices)
      ) {
        this.selectedIndex = 0
        this.review?.select(false)
      }
      this.view = next
      this.display.set(this.view.frame)
    } catch (error) {
      this.message = error instanceof Error
        ? error.message
        : "Native rendering failed"
      this.publish({
        connected: this.connected,
        paired: !!this.api.sessionToken,
        nativeReady: this.nativeReady,
        reviewLocked: this.review !== null,
        venue: this.venue,
        voice: this.voicePhase,
        state: this.state,
        message: this.message,
        transcript: this.transcript,
        newsPairing: this.newsPairing,
      })
    }
  }

  private fail(message: string): void {
    this.message = message
    this.activeRequest = null
    this.voicePhase = "idle"
    void this.voice?.stop(true)
    if (!this.review) {
      this.page = {
        kind: "message",
        title: "Unavailable",
        text: message,
        part: 0,
      }
    }
    this.render()
  }

  async pair(code: string): Promise<void> {
    if (!/^\d{6}$/.test(code)) {
      throw new Error("Enter the six-digit owner pairing code")
    }
    await Effect.runPromise(this.api.pair(code))
    await this.adoptSession()
  }
  async connectOkx(credentials: OkxConnectionRequest): Promise<void> {
    await Effect.runPromise(this.api.connectOkx(credentials))
    await this.adoptSession()
  }

  async adoptSession(): Promise<void> {
    if (!this.api.sessionToken) return
    this.connection.disconnect()
    await this.cancelVoice()
    this.state = null
    this.stateSequence = -1
    this.serverClockOffset = 0
    this.review = null
    this.page = { kind: "session", offset: 0 }
    this.stack = []
    this.selectedIndex = 0
    this.transcript = ""
    this.newsPairing = null
    this.readIds.clear()
    this.dismissedReview.clear()
    this.seenAlerts.clear()
    this.venue = "auto"
    if (this.active) this.connection.connect()
    this.message = "Connected; loading authenticated state"
    this.render()
  }

  async snapshot(): Promise<void> {
    const epoch = this.connectionEpoch
    try {
      const state = await Effect.runPromise(this.api.snapshot())
      if (epoch === this.connectionEpoch && this.active) this.applyState(state)
    } catch (error) {
      if (epoch === this.connectionEpoch && this.active) {
        this.fail(
          error instanceof Error ? error.message : "State reload failed",
        )
      }
    }
  }

  private applyState(state: PlatformState): void {
    if (state.seq < this.stateSequence) return
    this.stateSequence = state.seq
    this.serverClockOffset = state.serverAt - Date.now()
    this.state = state
    if (
      this.review?.pending && state.receipt?.review.id === this.review.review.id
    ) {
      this.review = null
      this.page = { kind: "receipt", receipt: state.receipt, part: 0 }
    } else if (
      this.page.kind === "receipt" && state.receipt?.id === this.page.receipt.id
    ) {
      this.page = { ...this.page, receipt: state.receipt }
    } else if (
      !this.review
      && this.voicePhase === "idle"
      && !this.activeRequest
      && state.review
      && !this.dismissedReview.has(state.review.id)
      && state.review.expiresAt > Date.now() + this.serverClockOffset
    ) {
      this.openReview(state.review)
    }
    if (
      this.active && !this.review && this
          .voicePhase === "idle" && !this
        .activeRequest
    ) {
      const alert = state.alerts.find(item =>
        item.triggeredAt !== null && !this.seenAlerts.has(item.id)
      )
      if (alert) {
        this.seenAlerts.add(alert.id)
        this.open({
          kind: "message",
          title: "Price alert",
          text:
            `${alert.instrument.venue} ${alert.instrument.id}\n${alert.direction} ${alert.price}\nCurrent ${
              alert.quote?.last ?? "unavailable"
            } ${alert.quote?.currency ?? ""}\n${
              alert.quote?.mode ?? "unavailable"
            }; source ${
              alert.quote?.sourceAt === null || !alert.quote
                ? "unknown"
                : new Date(alert.quote.sourceAt).toISOString()
            }\nNo order was submitted.`,
          part: 0,
        })
      }
    }
    this.message = this.connected
      ? "Authenticated state connected"
      : "Snapshot loaded; reconnecting"
    if (state.news.length) void this.loadReads()
    this.render()
  }

  private deviceId(): string {
    let id = this.api.storage.getItem("see-through.device")
    if (!id) {
      id = crypto.randomUUID()
      this.api.storage.setItem("see-through.device", id)
    }
    return id
  }

  /** On resume/reconnect the lens reloads per-device read state to mark unread news. */
  private async loadReads(): Promise<void> {
    try {
      const reads = await Effect.runPromise(this.api.newsReads(this.deviceId()))
      this.readIds = new Set(reads.map(read => read.newsId))
      this.render()
    } catch {
      /* Read markers are cosmetic; a failed load leaves stories unmarked. */
    }
  }

  private event(event: ServerEvent): void {
    if (event.type === "state") {
      this.applyState(event.state)
      return
    }
    if (event.requestId !== this.activeRequest) return
    if (event.type === "transcript") {
      this.transcript = event.text
      if (this.page.kind === "voice") {
        this.page = {
          ...this.page,
          transcript: event.text,
        }
      }
      this.render()
    } else if (event.type === "result") {
      this.response(
        event.result,
        event.requestId,
      )
    } else if (event.type === "error") {
      this.fail(`${event.code}: ${event.message}`)
    } else {
      this.message = event.status
      if (event.status === "idle") {
        this.activeRequest = null
        this.voicePhase = "idle"
        if (!this.transcript.trim()) {
          this.page = {
            kind: "message",
            title: "No speech detected",
            text: "Try a short, deliberate spoken request.",
            part: 0,
          }
        }
        this.restoreVenue()
      }
      this.render()
    }
  }

  private response(response: AssistantResponse, requestId: string): void {
    if (
      !canPresentResponse({
        requestId,
        activeRequestId: this.activeRequest,
        reviewOpen: this.review !== null,
        captureOpen: this.voice.recording,
        appActive: this.active,
      })
    ) return
    this.activeRequest = null
    this.voicePhase = "idle"
    this.restoreVenue()
    switch (response.kind) {
      case "telegram_pairing":
        this.newsPairing = { url: response.url, expiresAt: response.expiresAt }
        this.open({
          kind: "message",
          title: "Link Telegram on phone",
          text:
            `${response.text}\nOpen the link in phone setup, then tap Start in Telegram. Linking does not enable delivery or personalization.`,
          part: 0,
        })
        break
      case "proposal":
        this.openReview(response.review)
        break
      case "presentation":
        if (response.presentation.requestId !== requestId) {
          this.fail("Research response request mismatch")
          return
        }
        this.open({
          kind: "presentation",
          presentation: response.presentation,
          part: 0,
        })
        break
      case "error":
        this.open({
          kind: "message",
          title: response.code,
          text: response.message,
          part: 0,
        })
        break
      case "question":
        this.open({
          kind: "message",
          title: "Please clarify",
          text: response.text,
          part: 0,
          reply: true,
        })
        break
      case "text":
        this.open({
          kind: "message",
          title: "SeeThrough",
          text: response.text,
          part: 0,
        })
        break
    }
    this.render()
  }

  private async typed(text: string): Promise<void> {
    if (this.review) {
      throw new Error(
        "Finish or discard the immutable review before another request",
      )
    }
    if (!text.trim() || text.length > 2000) {
      throw new Error("Enter a request of 1 to 2,000 characters")
    }
    await this.cancelVoice()
    const requestId = crypto.randomUUID()
    this.activeRequest = requestId
    this.transcript = text
    this.voicePhase = "thinking"
    this.page = { kind: "voice", phase: "thinking", transcript: text }
    this.render()
    const result = await Effect.runPromise(
      this.api.intent(text, this.venue, requestId),
    )
    this.response(result, requestId)
  }

  private restoreVenue(): void {
    if (this.venue === "auto") return
    if (
      this.voice.busy
      || this.voicePhase !== "idle"
      || this.activeRequest
      || !this.connection.ready
    ) return
    this.connection.selectVenue(this.venue)
  }

  selectVenue(venue: string): void {
    if (this.review || this.voicePhase !== "idle" || this.voice.busy) {
      throw new Error("Venue is locked during review or speech")
    }
    if (!this.state?.venues.some(item => item.venue === venue)) {
      throw new Error("Unknown venue")
    }
    this.venue = venue
    this.restoreVenue()
    this.page = { kind: "session", offset: 0 }
    this.stack = []
    this.render()
  }

  private open(page: Page): void {
    this.stack = []
    this.page = page
  }

  private openReview(review: Review): void {
    if (
      this.review || review.expiresAt <= Date.now() + this.serverClockOffset
    ) return
    this.review = new ReviewSelection(review, crypto.randomUUID())
    this.page = { kind: "review", review: this.review.review, part: 0 }
    this.stack = []
    this.voicePhase = "idle"
    this.activeRequest = null
  }

  private async speak(source = AudioInputSource.Glasses): Promise<void> {
    if (!this.nativeReady || !this.active) {
      throw new Error("Native startup must complete before microphone capture")
    }
    if (this.review) {
      throw new Error("Voice cannot alter or authorize an open review")
    }
    if (this.voice.recording) {
      await this.voice.stop(false)
      return
    }
    const cancellation = this.cancelVoice()
    const generation = this.voiceGeneration
    await cancellation
    if (generation !== this.voiceGeneration) return
    if (!this.active) {
      throw new Error("Plugin became inactive before microphone startup")
    }
    this.voiceSource = source
    this.transcript = ""
    this.activeRequest = crypto.randomUUID()
    await this.voice.start(this.activeRequest, source)
  }

  /** Explicitly labeled fallback: the Even App bridge captures the phone mic under its own permission. */
  private async speakPhone(): Promise<void> {
    await this.speak(AudioInputSource.Phone)
  }

  private async cancelVoice(): Promise<void> {
    this.voiceGeneration++
    const requestId = this.activeRequest
    this.activeRequest = null
    await this.voice.stop(true)
    if (requestId && this.connection.ready) {
      this.connection.control({ type: "voice.cancel", requestId })
    }
    this.voicePhase = "idle"
  }

  private async input(event: EvenHubEvent): Promise<void> {
    const input = routeInput(event)
    if (!input) {
      console.debug("SeeThrough ignored native event", Object.keys(event))
      return
    }
    if (input.kind !== "audio") {
      console.debug(
        "SeeThrough native input",
        JSON.stringify({
          kind: input.kind,
          active: this.active,
          nativeReady: this.nativeReady,
          frameReady: this.view !== null
            && this.display.renderedKey === this.view.frame.key,
          phase: this.voicePhase,
          recording: this.voice.recording,
          review: this.review !== null,
        }),
      )
    }
    if (input.kind === "audio") {
      this.voice.frame(input.pcm, input.source)
      return
    }
    if (input.kind === "suspend") {
      await this.suspend()
      return
    }
    if (input.kind === "resume") {
      this.resume()
      return
    }
    if (!this.active) {
      if (["press", "click", "up", "down"].includes(input.kind)) {
        // A glasses gesture proves foreground intent; a phone webview may stay hidden.
        this.resume()
      }
      return
    }
    if (input.kind === "release") {
      this.voiceGeneration++
      await this.voice.stop(false)
      return
    }
    if (input.kind === "back") {
      await this.back()
      return
    }
    if (input.kind === "press") {
      // Hold to talk: a repeated press while the button is held must never end the capture; only release or Stop does.
      if (!this.voice.busy) await this.speak()
      return
    }
    if (!this.view || this.display.renderedKey !== this.view.frame.key) return
    if (input.kind === "up" || input.kind === "down") {
      const finalReviewPage = this.page.kind === "review"
        && this.page.part >= pages(reviewTerms(this.page.review), 145).length
      this.selectedIndex = input.index
        ?? Math.max(
          0,
          Math.min(
            this.view.actions.length - 1,
            this.selectedIndex + (input.kind === "down" ? 1 : -1),
          ),
        )
      if (finalReviewPage && this.review && !this.review.pending) {
        this.review.select(this.selectedIndex === 1)
      }
      return
    }
    if (input.kind === "click") {
      const index = input.index ?? this.selectedIndex
      const action = this.view.actions[index]
      if (action) await this.action(action)
    }
  }

  private async action(action: Action): Promise<void> {
    switch (action.kind) {
      case "deleteAlert": {
        if (this.review || this.voicePhase !== "idle" || !this.active) return
        const epoch = this.connectionEpoch
        await Effect.runPromise(this.api.deleteAlert(action.id))
        if (
          epoch !== this.connectionEpoch || !this.active || this
            .review || this
              .voicePhase !== "idle"
        ) return
        this.page = { kind: "alerts", offset: 0 }
        await this.snapshot()
        break
      }
      case "newsAction": {
        if (
          this.newsPending || this.review || this
              .voicePhase !== "idle" || !this
            .active
        ) return
        this.newsPending = true
        const originPage = this.page
        const epoch = this.connectionEpoch
        try {
          const page = await performNewsOperation(
            this.api,
            action.operation,
            (url, expiresAt) => {
              if (
                epoch === this.connectionEpoch
                && this.active
                && this.api.sessionToken
              ) this.newsPairing = { url, expiresAt }
            },
          )
          if (
            epoch !== this.connectionEpoch || !this.active || this
              .review || this
                .voicePhase !== "idle" || this
                .page !== originPage
          ) return
          if (this.page.kind === "newsSettings") this.page = page
          else this.open(page)
        } finally {
          this.newsPending = false
        }
        break
      }
      case "back":
        await this.back()
        return
      case "speak":
        await this.speak()
        return
      case "speakPhone":
        await this.speakPhone()
        return
      case "stopVoice":
        if (this.voice.recording) await this.voice.stop(false)
        else {
          await this.cancelVoice()
          this.page = this.stack.pop() ?? { kind: "session", offset: 0 }
          this.render()
        }
        return
      case "positions":
      case "orders":
      case "news":
      case "alerts":
        this.open({ kind: action.kind, offset: 0 })
        break
      case "research":
        if (this.state?.presentation) {
          this.open({
            kind: "presentation",
            presentation: this.state.presentation,
            part: 0,
          })
        } else {this.open({
            kind: "message",
            title: "Research",
            text:
              "Long-press or select Speak to ask a factual question, ranking, exact instrument chart, or scoped options request. Release to finish. Speech can draft a review, never confirm one.",
            part: 0,
          })}
        break
      case "venue":
        this.selectVenue(action.venue)
        return
      case "page":
        this.selectedIndex = 0
        if (action.page.kind === "review") {
          this.review?.select(false)
          this.page = action.page
        } else if (action.page.kind === this.page.kind) this.page = action.page
        else this.open(action.page)
        break
      case "quote": {
        const quote = await Effect.runPromise(this.api.quote(action.instrument))
        if (this.review || this.voicePhase !== "idle") return
        this.open({
          kind: "instrument",
          instrument: action.instrument,
          quote,
          greeks: action.greeks,
          part: 0,
        })
        break
      }
      case "draftSell":
        await this.typed(
          `Draft selling my owned position in exact instrument ${action.instrument.venue}:${action.instrument.id}. Ask for missing order terms.`,
        )
        return
      case "cancel": {
        if (!action.order.venueOrderId) {
          throw new Error(
            "Broker order ID is not available; reconcile before cancellation",
          )
        }
        const review = await Effect.runPromise(
          this.api.propose({
            kind: "cancel",
            instrument: action.order.instrument,
            venueOrderId: action
              .order
              .venueOrderId,
          }),
        )
        if (!this.review && this.voicePhase === "idle") this.openReview(review)
        break
      }
      case "reject":
        await this.reject()
        return
      case "confirm": {
        const selected = this.review
        if (
          !selected
          || this.page.kind !== "review"
          || this.page.part < pages(reviewTerms(selected.review), 145).length
          || !selected.confirm(Date.now() + this.serverClockOffset)
        ) return
        this.dismissedReview.add(selected.review.id)
        this.render()
        try {
          const receipt = await Effect.runPromise(
            this.api.confirm(selected.review, selected.idempotencyKey),
          )
          if (this.review === selected) {
            this.review = null
            this.page = { kind: "receipt", receipt, part: 0 }
          }
        } catch (error) {
          // These policy failures happen before a durable broker operation exists.
          // Unknown/transport failures retain the consumed approval for reconciliation.
          if (
            error instanceof PlatformError
            && ["EXPIRED", "REJECTED", "PERMISSION"].includes(error.code)
            && this.review === selected
          ) {
            this.review = null
            this.page = {
              kind: "message",
              title: "Review not authorized",
              text:
                `${error.message}\nRequest a new review with current terms.`,
              part: 0,
            }
          } else throw error
        }
        break
      }
      case "chart": {
        const requestId = crypto.randomUUID()
        this.activeRequest = requestId
        const dataset = await Effect.runPromise(
          this.api.history(action.instrument, "1m", "1d"),
        )
        if (
          this.activeRequest !== requestId || this.review || this
              .voicePhase !== "idle"
        ) return
        this.activeRequest = null
        this.open({
          kind: "presentation",
          presentation: {
            kind: "chart",
            requestId,
            dataset,
            requestedRange: "1m",
            gaps: [],
          },
          part: 0,
        })
        break
      }
      case "refreshReceipt":
        if (this.page.kind === "receipt") {
          const id = this.page.receipt.id
          const receipt = await Effect.runPromise(this.api.receipt(id))
          if (this.page.kind === "receipt" && this.page.receipt.id === id) {
            this.page = { ...this.page, receipt }
          }
        }
        break
      case "range": {
        const ranges = ["1d", "1w", "1m", "3m", "1y"] as const
        const range =
          ranges[(ranges.indexOf(action.history.range) + 1) % ranges.length]!
        const interval = range === "1d" ? "5m" : range === "1w" ? "1h" : "1d"
        await this.typed(
          `Show the chart for exact ${action.history.instrument.venue} instrument ${action.history.instrument.id}; range ${range}, interval ${interval}. Use fresh validated history and present the chart.`,
        )
        break
      }
      case "readNews": {
        let deviceId = this.api.storage.getItem("see-through.device")
        if (!deviceId) {
          deviceId = crypto.randomUUID()
          this.api.storage.setItem("see-through.device", deviceId)
        }
        await Effect.runPromise(this.api.readNews(action.id, deviceId))
        this.readIds.add(action.id)
        this.message = "Marked read on this device"
        break
      }
      case "notifyNews":
        await Effect.runPromise(this.api.notifyNews(action.id))
        this.message =
          "Phone delivery requested; API acceptance is not proof of reading"
        break
    }
    this.render()
  }

  private async reject(): Promise<void> {
    const selected = this.review
    if (!selected || selected.pending) return
    this.dismissedReview.add(selected.review.id)
    this.review = null
    this.page = { kind: "session", offset: 0 }
    this.render()
    await Effect.runPromise(this.api.reject(selected.review.id))
  }

  private async back(): Promise<void> {
    await this.cancelVoice()
    if (this.review) {
      if (this.review.pending) {
        await this.snapshot()
        return
      }
      await this.reject()
      return
    }
    if (this.page.kind === "session") {
      await this.display.exitDialog()
      return
    }
    this.stack = []
    this.page = { kind: "session", offset: 0 }
    this.render()
  }

  async suspend(): Promise<void> {
    this.active = false
    this.voice.setEnabled(false)
    this.display.pause()
    await this.cancelVoice()
    this.connection.disconnect()
    this.render()
  }

  resume(): void {
    this.active = true
    this.voice.setEnabled(true)
    this.display.resume()
    this.connection.connect()
    if (this.api.sessionToken) void this.snapshot()
    this.render()
  }

  async logout(): Promise<void> {
    const token = this.api.sessionToken
    await this.suspend()
    try {
      if (this.api.sessionToken === token) {
        await Effect.runPromise(this.api.revokeSession())
      }
    } finally {
      this.state = null
      this.review = null
      this.stack = []
      this.venue = "auto"
      this.newsPairing = null
      this.page = { kind: "session", offset: 0 }
      this.resume()
    }
  }

  async dispose(): Promise<void> {
    await this.suspend()
    clearInterval(this.countdown)
    this.unsubscribe?.()
    this.unsubscribe = null
    this.display.dispose()
  }
}
