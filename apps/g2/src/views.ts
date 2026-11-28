import type {
  Instrument,
  OrderState,
  Position,
  Quote,
} from "../../../packages/contracts/src/broker"
import type {
  Alert,
  OperationReceipt,
  PlatformState,
  Review,
} from "../../../packages/contracts/src/platform"
import type {
  HistoryData,
  Presentation,
} from "../../../packages/contracts/src/research"
import type { NewsItem } from "../../../packages/contracts/src/telegram"
import type { LensFrame } from "./display"
import { type NewsAction, type NewsPage, newsSettingsView } from "./news"
import { chartRaster, type Raster } from "./raster"

export type Page =
  | NewsPage
  | {
    readonly kind: "session" | "positions" | "orders" | "news" | "alerts"
    readonly offset: number
  }
  | {
    readonly kind: "position"
    readonly position: Position
    readonly part: number
  }
  | {
    readonly kind: "order"
    readonly order: OrderState
    readonly part: number
  }
  | {
    readonly kind: "instrument"
    readonly instrument: Instrument
    readonly quote: Quote | null
    readonly greeks: Position["greeks"]
    readonly part: number
  }
  | {
    readonly kind: "presentation"
    readonly presentation: Presentation
    readonly part: number
  }
  | { readonly kind: "story"; readonly story: NewsItem; readonly part: number }
  | { readonly kind: "alert"; readonly alert: Alert; readonly part: number }
  | { readonly kind: "review"; readonly review: Review; readonly part: number }
  | {
    readonly kind: "receipt"
    readonly receipt: OperationReceipt
    readonly part: number
  }
  | {
    readonly kind: "message"
    readonly title: string
    readonly text: string
    readonly part: number
    readonly instrument?: Instrument
    readonly greeks?: Position["greeks"]
  }
  | {
    readonly kind: "voice"
    readonly phase: string
    readonly transcript: string
    readonly microphone?: string
  }

export type Action =
  | NewsAction
  | {
    readonly kind:
      | "back"
      | "speak"
      | "speakPhone"
      | "stopVoice"
      | "positions"
      | "orders"
      | "news"
      | "alerts"
      | "research"
      | "reject"
      | "confirm"
      | "refreshReceipt"
  }
  | { readonly kind: "venue"; readonly venue: string }
  | { readonly kind: "page"; readonly page: Page }
  | {
    readonly kind: "quote"
    readonly instrument: Instrument
    readonly greeks: Position["greeks"]
  }
  | { readonly kind: "cancel"; readonly order: OrderState }
  | { readonly kind: "chart"; readonly instrument: Instrument }
  | { readonly kind: "draftSell"; readonly instrument: Instrument }
  | { readonly kind: "range"; readonly history: HistoryData }
  | { readonly kind: "notifyNews" | "readNews"; readonly id: string }
  | { readonly kind: "deleteAlert"; readonly id: string }

export interface NativeView {
  readonly frame: LensFrame
  readonly actions: readonly Action[]
}
export interface ViewContext {
  readonly state: PlatformState | null
  readonly venue: string
  readonly connected: boolean
  readonly logo: Raster
  readonly now: number
  readonly reviewPending: boolean
  readonly readIds: ReadonlySet<string>
  readonly chart: (
    presentation: Extract<Presentation, { kind: "chart" }>,
  ) => Raster
}

export function pages(text: string, budget = 150): readonly string[] {
  const characters = [...text.replaceAll("\r", "")]
  const result: string[] = []
  for (let offset = 0; offset < characters.length;) {
    let end = Math.min(characters.length, offset + budget)
    if (end < characters.length) {
      const chunk = characters.slice(offset, end).join("")
      const boundary = Math.max(chunk.lastIndexOf("\n"), chunk.lastIndexOf(" "))
      if (boundary > budget / 2) end = offset + boundary + 1
    }
    result.push(characters.slice(offset, end).join(""))
    offset = end
  }
  return result.length ? result : ["Unavailable"]
}

export function instrumentTerms(instrument: Instrument): string {
  const option = instrument.option
  return `${instrument.venue} ${instrument.symbol}\nID ${instrument.id}\n${
    option
      ? `${option.expiry} ${option.strike} ${option.right}\nMultiplier ${instrument.contractValue} ${instrument.contractValueCurrency}\n`
      : ""
  }Units ${instrument.quantityUnit}; premium ${instrument.priceCurrency}; settle ${instrument.settlementCurrency}`
}

export function reviewTerms(review: Review): string {
  const order = review.order, cancel = review.cancel
  const preview = review.preview
  return `${review.venue} ${review.environment.toUpperCase()} account …${review.accountSuffix}\n${
    order
      ? `${
        instrumentTerms(order.instrument)
      }\n${order.side.toUpperCase()} ${order.quantity} ${order.instrument.quantityUnit}\n${order.orderType.toUpperCase()} ${
        order.limitPrice ?? "market estimate"
      } ${order.instrument.priceCurrency}\nTIF ${order.timeInForce}; ${
        order.closeOnly
          ? "close only"
          : "long only"
      }`
      : cancel
      ? `CANCEL ${cancel.instrument.id}\nOrder ${
        cancel.venueOrderId ?? cancel.clientOrderId
      }\nRemaining ${cancel.remainingQuantity}; filled ${cancel.filledQuantity}`
      : "Invalid ticket: no order"
  }\n${
    preview
      ? `Quote ${preview.quote.mode}; source ${
        timestamp(
          preview
            .quote
            .sourceAt,
        )
      }\nWorst-case outlay ${
        preview.maximumOutlay
          ? `${preview.maximumOutlay.amount} ${preview.maximumOutlay.currency}`
          : "unavailable; no guaranteed market fill"
      }`
      : "Cancel review; no market quote required"
  }\n${review.warnings.join("\n")}\nExpires ${
    timestamp(review.expiresAt)
  }\nTicket ${review.ticketHash}`
}

function timestamp(value: number | null): string {
  return value === null
    ? "unknown"
    : new Date(value).toISOString().replace("T", " ").replace(".000Z", "Z")
}
function short(value: string, maximum = 54): string {
  return [...value].length <= maximum
    ? value
    : [...value].slice(0, maximum - 3).join("") + "..."
}

export function nativeView(page: Page, context: ViewContext): NativeView {
  const state = context.state
  const make = (
    title: string,
    body: string,
    choices: readonly string[],
    actions: readonly Action[],
    image?: Raster,
    branding = false,
  ): NativeView => ({
    frame: {
      key: JSON.stringify(page) + `:${title}:${body}:${choices.join("|")}`,
      title: short(title, 48),
      body,
      choices,
      ...(image ? { image } : {}),
      ...(branding ? { branding: true } : {}),
    },
    actions,
  })
  const detail = (
    title: string,
    text: string,
    part: number,
    extra: readonly [string, Action][] = [],
  ): NativeView => {
    const chunks = pages(text)
    const index = Math.min(part, chunks.length - 1)
    const next: Page = "part" in page
      ? { ...page, part: (index + 1) % chunks.length }
      : page
    const controls: [string, Action][] = []
    if (chunks.length > 1) {
      controls.push([`Page ${index + 1}/${chunks.length} - next`, {
        kind: "page",
        page: next,
      }])
    }
    controls.push(...extra, ["Back", { kind: "back" }])
    return make(
      title,
      chunks[index]!,
      controls.map(([label]) => label),
      controls.map(([, action]) => action),
    )
  }
  const list = (
    title: string,
    body: string,
    entries: readonly [string, Action][],
    offset: number,
  ): NativeView => {
    const visible = entries.slice(offset, offset + 3)
    const morePage: Page = "offset" in page
      ? { ...page, offset: offset + 3 }
      : page.kind === "presentation"
      ? { ...page, part: offset + 3 }
      : page
    if (offset + 3 < entries.length) {
      visible.push(["More", { kind: "page", page: morePage }])
    }
    visible.push(["Back", { kind: "back" }])
    return make(
      title,
      entries.length
        ? short(body, 65)
        : "No results available for this venue/scope.",
      visible.map(([label]) => short(label, 36)),
      visible.map(([, action]) => action),
    )
  }

  switch (page.kind) {
    case "session": {
      const account = state?.accounts.find(item => item.venue === context.venue)
      const readiness = state?.readiness.find(item =>
        item.venue === context.venue
      )
      const body = account
        ? `${account.venue} ${account.environment.toUpperCase()}\nEquity ${
          account.equity
            ? `${account.equity.amount} ${account.equity.currency}`
            : "unavailable"
        }\nPnL ${
          account.dayPnl
            ? `${account.dayPnl.amount} ${account.dayPnl.currency}`
            : "unavailable"
        }\n${
          readiness?.ready
            ? "Ready"
            : short(readiness?.reason ?? "Not ready", 40)
        }; ${context.connected ? "connected" : "offline"}`
        : state
        ? `${context.venue || "No venue configured"}\n${
          readiness?.reason
            ?? "Account snapshot unavailable; check provider setup"
        }\n${context.connected ? "Connected" : "Offline"}`
        : "Pair in Even App setup.\nClarity before every move."
      const entries: [string, Action][] = [
        ["Speak", { kind: "speak" }],
        ["Speak (phone mic)", { kind: "speakPhone" }],
        ["Positions", { kind: "positions" }],
        ["Orders", { kind: "orders" }],
        ["Research", { kind: "research" }],
        ["News", { kind: "news" }],
        ["Alerts", { kind: "alerts" }],
        ...(state?.venues.map(item =>
          [item.label, { kind: "venue", venue: item.venue }] as [string, Action]
        ) ?? []),
      ]
      if (account) {
        entries.splice(1, 0, ["Account details", {
          kind: "page",
          page: {
            kind: "message",
            title: "Account snapshot",
            text: [
              `${account.venue} ${account.environment.toUpperCase()} account …${
                account.accountId.slice(-4)
              }`,
              `Equity ${
                account.equity
                  ? `${account.equity.amount} ${account.equity.currency}`
                  : "unavailable"
              }`,
              `Day PnL ${
                account.dayPnl
                  ? `${account.dayPnl.amount} ${account.dayPnl.currency}`
                  : "unavailable"
              }`,
              `Available ${
                account
                    .available
                    .length
                  ? account
                    .available
                    .map(money => `${money.amount} ${money.currency}`)
                    .join("; ")
                  : "unavailable"
              }`,
              `Received ${timestamp(account.receivedAt)}`,
              `${
                readiness?.ready
                  ? "Ready"
                  : readiness?.reason ?? "Not ready"
              }; unlike currencies are not summed.`,
            ]
              .join("\n"),
            part: 0,
          },
        }])
      }
      const visible = entries.slice(page.offset, page.offset + 3)
      visible.push([page.offset + 3 < entries.length ? "More" : "First", {
        kind: "page",
        page: {
          kind: "session",
          offset: page.offset + 3 < entries.length ? page.offset + 3 : 0,
        },
      }])
      return make(
        "SeeThrough",
        short(body, 140),
        visible.map(([label]) => short(label, 24)),
        visible.map(([, action]) => action),
        context.logo,
        true,
      )
    }
    case "positions":
      return list(
        "Positions",
        "Actual holdings; per-venue units",
        (state?.positions.filter(item =>
          item.instrument.venue === context.venue
        ) ?? [])
          .map(
            position => [
              `${position.instrument.symbol} ${position.quantity} ${position.instrument.quantityUnit}`,
              { kind: "page", page: { kind: "position", position, part: 0 } },
            ],
          ),
        page.offset,
      )
    case "orders":
      return list(
        "Orders",
        "Acknowledged is not filled",
        (state?.orders.filter(item => item.venue === context.venue) ?? []).map(
          order => [`${order.instrument.id} ${order.status}`, {
            kind: "page",
            page: { kind: "order", order, part: 0 },
          }],
        ),
        page.offset,
      )
    case "position":
      return detail(
        "Position",
        `${
          instrumentTerms(page.position.instrument)
        }\nQuantity ${page.position.quantity}\nPnL ${
          page.position.unrealizedPnl
            ? `${page.position.unrealizedPnl.amount} ${page.position.unrealizedPnl.currency}`
            : "unavailable"
        }\nReceived ${timestamp(page.position.receivedAt)}`,
        page.part,
        [["Quote", {
          kind: "quote",
          instrument: page.position.instrument,
          greeks: page.position.greeks,
        }], ["Draft sell", {
          kind: "draftSell",
          instrument: page.position.instrument,
        }], ["Watch in news", {
          kind: "newsAction",
          operation: {
            op: "watch",
            instrument: page.position.instrument,
          },
        }]],
      )
    case "order":
      return detail(
        "Order status",
        `${page.order.venue} ${page.order.instrument.id}\n${page.order.status}\nBroker ${
          page.order.venueOrderId ?? "not assigned"
        }\nRequested ${page.order.requestedQuantity}; filled ${page.order.filledQuantity}; remaining ${page.order.remainingQuantity}\nAverage ${
          page.order.averageFillPrice
            ? `${page.order.averageFillPrice.amount} ${page.order.averageFillPrice.currency}`
            : "unavailable"
        }\n${page.order.reason ?? ""}\nAs of ${
          timestamp(page.order.updatedAt)
        }`,
        page.part,
        [["Review cancellation", { kind: "cancel", order: page.order }]],
      )
    case "instrument": {
      const quote = page.quote, greeks = page.greeks
      return detail(
        page.instrument.kind === "option"
          ? "Option contract"
          : "Instrument quote",
        `${instrumentTerms(page.instrument)}\nBid ${
          quote?.bid ?? "unavailable"
        }; ask ${quote?.ask ?? "unavailable"}; last ${
          quote?.last ?? "unavailable"
        } ${page.instrument.priceCurrency}\n${
          quote?.mode ?? "unavailable"
        }; source ${timestamp(quote?.sourceAt ?? null)}\n${
          page.instrument.kind === "option"
            ? `Delta ${greeks?.delta ?? "unavailable"}; gamma ${
              greeks?.gamma ?? "unavailable"
            }; theta ${greeks?.theta ?? "unavailable"}; vega ${
              greeks?.vega ?? "unavailable"
            }`
            : ""
        }`,
        page.part,
        [
          ["Chart", {
            kind: "chart",
            instrument: page.instrument,
          }],
          ["Speak", { kind: "speak" }],
          ["Watch in news", {
            kind: "newsAction",
            operation: { op: "watch", instrument: page.instrument },
          }],
        ],
      )
    }
    case "presentation": {
      const presentation = page.presentation
      if (presentation.kind === "summary") {
        return detail(
          "Research summary",
          `${presentation.headline}\n${presentation.body}\n${
            presentation
              .facts
              .map(fact => `${fact.label}: ${fact.value} ${fact.unit}`)
              .join("\n")
          }\n${
            presentation
              .datasets
              .map(dataset =>
                `${dataset.provider} ${dataset.mode}; as of ${
                  timestamp(dataset.sourceAt)
                }; ${dataset.coverage}`
              )
              .join("\n")
          }\n${
            presentation
              .sources
              .map(source =>
                `${source.publisher} ${source.url}\nPublished ${
                  timestamp(source.publishedAt)
                }; retrieved ${timestamp(source.retrievedAt)}`
              )
              .join("\n")
          }`,
          page.part,
          [["Follow-up: Speak", { kind: "speak" }]],
        )
      }
      if (presentation.kind === "chart") {
        const data = presentation.dataset
        if (!data.bars.length) {
          return detail(
            "Chart - empty",
            "No historical bars returned; no graph fabricated.",
            0,
          )
        }
        const body = short(
          `${data.range}/${data.interval} ${data.currency} ${data.mode}${
            data.partial
              ? " PARTIAL"
              : ""
          }\n${data.instrument.venue} ${timestamp(data.sourceAt)}`,
          88,
        )
        const image = context.chart(presentation)
        const maximum = data.bars.reduce(
          (value, bar) => Math.max(value, Number(bar.high)),
          -Infinity,
        )
        const minimum = data.bars.reduce(
          (value, bar) => Math.min(value, Number(bar.low)),
          Infinity,
        )
        const axis = `High ~\n${maximum.toPrecision(4)}\n\nLow ~\n${
          minimum.toPrecision(4)
        }`
        const view = make(`${data.instrument.symbol} chart`, body, [
          "Change range",
          "Metadata",
          "Back",
        ], [{ kind: "range", history: data }, {
          kind: "page",
          page: {
            kind: "message",
            title: "Chart provenance",
            text: `${
              instrumentTerms(data.instrument)
            }\nRequested ${presentation.requestedRange}; actual ${data.range}; interval ${data.interval}\nTimezone ${data.timezone}; session ${data.session}; adjustment ${data.adjustment}\n${data.mode}; ${
              data.partial ? "partial history" : "provider coverage"
            }\nSource ${timestamp(data.sourceAt)}; received ${
              timestamp(data.receivedAt)
            }\nFirst ${timestamp(data.bars[0]?.at ?? null)}; last ${
              timestamp(data.bars.at(-1)?.at ?? null)
            }\nGaps are not interpolated. High/low envelope and close line. Axis labels are rounded (~).`,
            part: 0,
          },
        }, { kind: "back" }], image)
        return { ...view, frame: { ...view.frame, axis } }
      }
      const data = presentation.dataset
      const entries: [string, Action][] = data.items.map((item, index) => {
        const text = [
          instrumentTerms(item.instrument),
          `Metric ${data.metric}: ${item.value} ${item.unit}; ${data.window}`,
          `Universe ${data.universe}; ${data.mode}; source ${
            timestamp(data.sourceAt)
          }`,
          `Bid ${item.quote?.bid ?? "unavailable"}; ask ${
            item.quote?.ask ?? "unavailable"
          } ${item.instrument.priceCurrency}`,
          `Volume ${item.volume ?? "unavailable"}; open interest ${
            item.openInterest ?? "unavailable"
          }`,
          `Delta ${item.greeks?.delta ?? "unavailable"}; gamma ${
            item.greeks?.gamma ?? "unavailable"
          }`,
          `Theta ${item.greeks?.theta ?? "unavailable"}; vega ${
            item.greeks?.vega ?? "unavailable"
          }`,
        ]
          .join("\n")
        return [
          `${index + 1}. ${item.instrument.symbol} ${item.value} ${item.unit}`,
          {
            kind: "page",
            page: {
              kind: "message",
              title: "Ranked instrument",
              text,
              instrument: item.instrument,
              greeks: item.greeks,
              part: 0,
            },
          },
        ]
      })
      return list(
        presentation.kind === "options"
          ? "Options discovery"
          : "Research ranking",
        `${data.metric}/${data.window} ${data.mode}; ${data.universe}`,
        entries,
        page.part,
      )
    }
    case "newsSettings":
      return newsSettingsView(page)
    case "news":
      return list(
        "SeeThrough News",
        state?.news.length
          ? "Cited information, never trade authority"
          : "No stories yet. Configure News settings; no news fabricated.",
        [
          ["News settings", { kind: "newsAction", operation: { op: "load" } }],
          ...(state?.news ?? []).map(story =>
            [
              `${
                context
                    .readIds
                    .has(story.id)
                  ? ""
                  : "• "
              }${story.headline}`,
              { kind: "page", page: { kind: "story", story, part: 0 } },
            ] as [string, Action]
          ),
        ],
        page.offset,
      )
    case "story":
      return detail(
        "Asset news",
        `${page.story.headline}\n${page.story.summary}\n${
          page
            .story
            .sources
            .map(source =>
              `${source.publisher}\n${source.url}\nPublished ${
                timestamp(source.publishedAt)
              }; retrieved ${timestamp(source.retrievedAt)}`
            )
            .join("\n")
        }\nDiscovered ${timestamp(page.story.discoveredAt)}`,
        page.part,
        [
          ["Why relevant?", {
            kind: "newsAction",
            operation: { op: "why", id: page.story.id },
          }],
          ["Mark read", { kind: "readNews", id: page.story.id }],
          ["Send to Telegram", { kind: "notifyNews", id: page.story.id }],
          ...page.story.assets.map(instrument =>
            [`Watch ${instrument.venue}:${instrument.id}`, {
              kind: "newsAction",
              operation: { op: "watch", instrument },
            }] as [string, Action]
          ),
        ],
      )
    case "alerts":
      return list(
        "Price alerts",
        "Active-app information only; create with Speak",
        (state?.alerts ?? []).map(
          alert => [
            `${alert.instrument.id} ${alert.direction} ${alert.price}`,
            { kind: "page", page: { kind: "alert", alert, part: 0 } },
          ],
        ),
        page.offset,
      )
    case "alert":
      return detail(
        page.alert.triggeredAt ? "Alert triggered" : "Alert watching",
        `${page.alert.instrument.venue} ${page.alert.instrument.id}\n${page.alert.direction} ${page.alert.price}\nCurrent ${
          page.alert.quote?.last ?? "unavailable"
        } ${page.alert.quote?.currency ?? ""}\n${
          page.alert.quote?.mode ?? "unavailable"
        }; source ${timestamp(page.alert.quote?.sourceAt ?? null)}\nTriggered ${
          timestamp(page.alert.triggeredAt)
        }\nNo order was submitted.`,
        page.part,
        [["Remove alert", { kind: "deleteAlert", id: page.alert.id }]],
      )
    case "review": {
      const parts = pages(reviewTerms(page.review), 145)
      const part = Math.min(page.part, parts.length)
      const remaining = Math.max(
        0,
        Math.ceil((page.review.expiresAt - context.now) / 1000),
      )
      if (context.reviewPending) {
        return make(
          "Approval sent",
          "Outcome pending. Do not repeat submission. Reconnect reloads the durable receipt.",
          ["Back"],
          [{ kind: "back" }],
        )
      }
      if (!remaining) {
        return make(
          "Review expired",
          "No authorization sent. Request a new review with current terms.",
          ["Discard"],
          [{ kind: "reject" }],
        )
      }
      if (part < parts.length) {
        return make(
          `Review ${part + 1}/${parts.length} - ${remaining}s`,
          parts[part]!,
          ["Read next", "NO - discard"],
          [{ kind: "page", page: { ...page, part: part + 1 } }, {
            kind: "reject",
          }],
        )
      }
      return make(
        `Review - ${remaining}s`,
        "NO is selected first. Scroll to YES, then tap to authorize this exact immutable ticket.",
        ["NO - discard", "YES - confirm"],
        [{ kind: "reject" }, { kind: "confirm" }],
      )
    }
    case "receipt":
      return detail(
        "Order receipt",
        `${page.receipt.review.venue} ${page.receipt.review.environment.toUpperCase()} account …${page.receipt.review.accountSuffix}\n${page.receipt.state.status}\nBroker ${
          page.receipt.state.venueOrderId ?? "not assigned"
        }\nFilled ${page.receipt.state.filledQuantity}; remaining ${page.receipt.state.remainingQuantity}\nAverage ${
          page.receipt.state.averageFillPrice
            ? `${page.receipt.state.averageFillPrice.amount} ${page.receipt.state.averageFillPrice.currency}`
            : "unavailable"
        }\n${page.receipt.state.reason ?? ""}\nUpdated ${
          timestamp(page.receipt.updatedAt)
        }\n${reviewTerms(page.receipt.review)}`,
        page.part,
        [["Refresh status", { kind: "refreshReceipt" }]],
      )
    case "message":
      return detail(
        page.title,
        page.text,
        page.part,
        page.instrument
          ? [["Quote", {
            kind: "quote",
            instrument: page.instrument,
            greeks: page.greeks ?? null,
          }], ["Chart", { kind: "chart", instrument: page.instrument }]]
          : [],
      )
    case "voice":
      return make(
        page.phase === "listening"
          ? "Listening"
          : page.phase === "opening"
          ? "Opening microphone"
          : "Thinking",
        short(
          page.transcript
            || `${
              page.microphone ?? "Glasses"
            } microphone. Release to finish; tap Stop as fallback.`,
          145,
        ),
        [page.phase === "thinking" ? "Cancel" : "Stop"],
        [{ kind: "stopVoice" }],
      )
  }
}

export const intervalMilliseconds = {
  "1m": 60_000,
  "5m": 300_000,
  "1h": 3_600_000,
  "1d": 86_400_000,
} as const
export function presentationRaster(
  presentation: Extract<Presentation, { kind: "chart" }>,
): Raster {
  return chartRaster(
    presentation.dataset.bars,
    intervalMilliseconds[presentation.dataset.interval],
    presentation.gaps,
  )
}
