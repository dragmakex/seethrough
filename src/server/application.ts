import * as Effect from "effect/Effect"
import type {
  Account,
  BrokerAdapter,
  Intent,
  OrderState,
  Position,
} from "../../packages/contracts/src/broker"
import { PlatformError } from "../../packages/contracts/src/errors"
import type {
  AssistantResponse,
  PlatformState,
  Review,
} from "../../packages/contracts/src/platform"
import type { Presentation } from "../../packages/contracts/src/research"
import type { NewsItem } from "../../packages/contracts/src/telegram"
import type { Authentication } from "./auth"
import type { TradingPolicy } from "./policy"

export interface Assistant {
  respond(
    sessionId: string,
    request: { text: string; venue: string; requestId: string },
  ): Effect.Effect<AssistantResponse, PlatformError>
}
export interface PlatformApplication {
  readonly auth: Authentication
  readonly policy: TradingPolicy
  readonly brokers: ReadonlyMap<string, BrokerAdapter>
  snapshot(sessionId: string): Effect.Effect<PlatformState, PlatformError>
  respond(
    sessionId: string,
    request: { text: string; venue: string; requestId: string },
  ): Effect.Effect<AssistantResponse, PlatformError>
  propose(
    sessionId: string,
    intent: Intent,
  ): Effect.Effect<Review, PlatformError>
  beginCapture(
    sessionId: string,
    requestId: string,
  ): Effect.Effect<void, PlatformError>
  endCapture(sessionId: string, requestId: string): void
}
const readVenueState = (
  broker: BrokerAdapter,
  venue: string,
  accounts: Account[],
  positions: Position[],
  orders: OrderState[],
  readiness: PlatformState["readiness"][number][],
) =>
  Effect
    .gen(function*() {
      const account = yield* broker.account()
      const held = yield* broker.positions()
      const working = yield* broker.orders()
      accounts.push(account)
      positions.push(...held)
      orders.push(...working)
      readiness.push({ venue, ready: true, reason: null })
    })
    .pipe(Effect.catch(error =>
      Effect.sync(() => {
        readiness.push({ venue, ready: false, reason: error.message })
      })
    ))
export function createApplication(options: {
  auth: Authentication
  policy: TradingPolicy
  brokers: ReadonlyMap<string, BrokerAdapter>
  assistant: Assistant
  now: () => number
  inbox: (
    sessionId: string,
  ) => Effect.Effect<readonly NewsItem[], PlatformError>
  setupErrors: ReadonlyMap<string, string>
  recordResearch?: (
    sessionId: string,
    presentation: Presentation,
  ) => Effect.Effect<void, PlatformError>
}): PlatformApplication {
  const { auth, policy, brokers, assistant, now, inbox, setupErrors } = options
  const presentations = new Map<string, Presentation>()
  const active = new Map<string, string>()
  const captures = new Map<string, string>()
  let seq = 0
  const snapshot = (sessionId: string) =>
    Effect.gen(function*() {
      yield* auth.authorize(sessionId)
      const accounts: Account[] = [],
        positions: Position[] = [],
        orders: OrderState[] = []
      const readiness: PlatformState["readiness"][number][] = []
      for (const [venue, broker] of brokers) {
        yield* readVenueState(
          broker,
          venue,
          accounts,
          positions,
          orders,
          readiness,
        )
      }
      for (const [venue, reason] of setupErrors) {
        if (!readiness.some(item => item.venue === venue)) {
          readiness.push({ venue, ready: false, reason })
        }
      }
      const news = yield* inbox(sessionId)
      const alerts = yield* policy
        .refreshAlerts(sessionId)
      const receipt = yield* policy
        .latestReceipt(sessionId)
      return {
        seq: ++seq,
        serverAt: now(),
        venues: [...brokers.values()].map(broker => broker.capabilities),
        accounts,
        positions,
        orders,
        review: policy.currentReview(sessionId),
        receipt,
        presentation: presentations.get(sessionId) ?? null,
        news: [...news],
        alerts: [...alerts],
        readiness,
      }
    })
  const completeResponse = (
    sessionId: string,
    request: { text: string; venue: string; requestId: string },
  ) =>
    Effect.gen(function*() {
      const response = yield* assistant.respond(sessionId, request)
      if (
        captures.has(sessionId)
        || (policy.currentReview(sessionId) && response.kind !== "proposal")
      ) {
        return yield* new PlatformError({
          code: "SUPERSEDED",
          message: "Request was superseded; current view is unchanged",
        })
      }
      if (response.kind === "presentation") {
        if (options.recordResearch) {
          yield* options.recordResearch(sessionId, response.presentation)
        }
        presentations.set(sessionId, response.presentation)
      }
      return response
    })
  const respond = (
    sessionId: string,
    request: { text: string; venue: string; requestId: string },
  ) =>
    Effect.gen(function*() {
      yield* auth.authorize(sessionId)
      if (policy.currentReview(sessionId)) {
        return yield* new PlatformError({
          code: "REVIEW_ACTIVE",
          message: "Finish the immutable review before asking again",
        })
      }
      if (captures.has(sessionId)) {
        return yield* new PlatformError({
          code: "VOICE_ACTIVE",
          message: "Finish voice capture before asking again",
        })
      }
      if (active.has(sessionId)) {
        return yield* new PlatformError({
          code: "REQUEST_ACTIVE",
          message: "Wait for the current request before asking again",
        })
      }
      active.set(sessionId, request.requestId)
      const releaseRequest = Effect.sync(() => {
        if (active.get(sessionId) === request.requestId) {
          active.delete(sessionId)
        }
      })
      return yield* completeResponse(sessionId, request).pipe(
        Effect.ensuring(releaseRequest),
      )
    })
  return {
    auth,
    policy,
    brokers,
    snapshot,
    respond,
    propose: (sessionId, intent) =>
      Effect.gen(function*() {
        yield* auth.authorize(sessionId)
        if (captures.has(sessionId) || active.has(sessionId)) {
          return yield* new PlatformError({
            code: "REQUEST_ACTIVE",
            message: "Finish capture or research before opening a review",
          })
        }
        return yield* policy.propose(sessionId, intent)
      }),
    beginCapture: (sessionId, requestId) =>
      Effect.gen(function*() {
        yield* auth.authorize(sessionId)
        if (
          captures.has(sessionId)
          || active.has(sessionId)
          || policy.currentReview(sessionId)
        ) {
          return yield* new PlatformError({
            code: "REQUEST_ACTIVE",
            message: "Finish capture, research or review before speaking",
          })
        }
        captures.set(sessionId, requestId)
      }),
    endCapture: (sessionId, requestId) => {
      if (captures.get(sessionId) === requestId) captures.delete(sessionId)
    },
  }
}
