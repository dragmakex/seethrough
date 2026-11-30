import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { expect, test } from "vitest"
import { PlatformError } from "../../packages/contracts/src/errors"
import { createApplication } from "./application"
import type { Authentication } from "./auth"
import type { TradingPolicy } from "./policy"

const auth: Authentication = {
  issuePairing: () => Effect.succeed({ code: "123456", expiresAt: 1000 }),
  pair: () => Effect.succeed({ token: "fixture-session" }),
  authenticate: () => Effect.succeed({ id: "owner", expiresAt: 1000 }),
  authorize: () => Effect.void,
  revoke: () => Effect.void,
}
// Assistant stub: signals entry, then blocks until the test releases it.
const blockedRespond = (
  entered: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) =>
  Effect.gen(function*() {
    yield* Deferred.succeed(entered, undefined)
    yield* Deferred.await(release)
    return { kind: "text" as const, text: "Completed safely" }
  })
const blockedRecording = (
  entered: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) =>
  Effect.gen(function*() {
    yield* Deferred.succeed(entered, undefined)
    yield* Deferred.await(release)
    return yield* new PlatformError({
      code: "RECORD_FAILED",
      message: "Recording failed",
    })
  })
const policy: TradingPolicy = {
  propose: () =>
    Effect.fail(
      new PlatformError({ code: "REJECTED", message: "No fixture order" }),
    ),
  confirm: () =>
    Effect.fail(
      new PlatformError({ code: "REJECTED", message: "No fixture order" }),
    ),
  reject: () => Effect.void,
  reconcile: () => Effect.void,
  evaluateAlerts: () => Effect.void,
  receipt: () =>
    Effect.fail(
      new PlatformError({ code: "REJECTED", message: "No fixture operation" }),
    ),
  currentReview: () => null,
  latestReceipt: () => Effect.succeed(null),
  setAlert: () =>
    Effect.fail(
      new PlatformError({ code: "REJECTED", message: "No fixture alert" }),
    ),
  getAlert: () =>
    Effect.fail(
      new PlatformError({ code: "REJECTED", message: "No fixture alert" }),
    ),
  refreshAlerts: () => Effect.succeed([]),
  deleteAlert: () => Effect.void,
}
test("an in-flight assistant cannot race a second request, new review or capture", () => {
  const program = Effect.gen(function*() {
    const entered = yield* Deferred.make<void>(),
      release = yield* Deferred.make<void>()
    const app = createApplication({
      auth,
      policy,
      brokers: new Map(),
      now: () => 1,
      inbox: () => Effect.succeed([]),
      setupErrors: new Map(),
      assistant: {
        respond: () => blockedRespond(entered, release),
      },
    })
    const first = yield* Effect.forkChild(
      app.respond("owner", {
        text: "Holdings",
        venue: "okx",
        requestId: "first",
      }),
    )
    yield* Deferred.await(entered)
    expect(
      (yield* Effect.exit(app
        .respond("owner", {
          text: "Other",
          venue: "okx",
          requestId: "second",
        })))
        ._tag,
    )
      .toBe("Failure")
    expect((yield* Effect.exit(app.beginCapture("owner", "speech")))._tag).toBe(
      "Failure",
    )
    expect(
      (yield* Effect.exit(app
        .propose("owner", {
          kind: "cancel",
          instrument: { venue: "okx", id: "BTC-USDT" },
          venueOrderId: "17",
        })))
        ._tag,
    )
      .toBe("Failure")
    yield* Deferred.succeed(release, undefined)
    expect(yield* Fiber.join(first)).toEqual({
      kind: "text",
      text: "Completed safely",
    })
    yield* app.beginCapture("owner", "next-speech")
    expect(
      (yield* Effect.exit(app
        .respond("owner", {
          text: "Other",
          venue: "okx",
          requestId: "third",
        })))
        ._tag,
    )
      .toBe("Failure")
    app.endCapture("owner", "next-speech")
  })
  return Effect.runPromise(program)
})

test("research stays single-flight until recording completes and failures do not publish", () => {
  const program = Effect.gen(function*() {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const app = createApplication({
      auth,
      policy,
      brokers: new Map(),
      now: () => 1,
      inbox: () => Effect.succeed([]),
      setupErrors: new Map(),
      assistant: {
        respond: () =>
          Effect.succeed({
            kind: "presentation",
            presentation: {
              kind: "summary",
              requestId: "first",
              headline: "Verified research",
              body: "No account data available",
              facts: [],
              sources: [],
              datasets: [],
            },
          }),
      },
      recordResearch: () => blockedRecording(entered, release),
    })
    const first = yield* Effect.forkChild(
      app
        .respond("owner", {
          text: "Holdings",
          venue: "okx",
          requestId: "first",
        })
        .pipe(Effect.exit),
    )
    yield* Deferred.await(entered)
    expect((yield* Effect.exit(app.beginCapture("owner", "speech")))._tag).toBe(
      "Failure",
    )
    expect(
      (yield* Effect.exit(app.respond("owner", {
        text: "Other",
        venue: "okx",
        requestId: "second",
      })))
        ._tag,
    )
      .toBe("Failure")
    expect((yield* app.snapshot("owner")).presentation).toBeNull()
    yield* Deferred.succeed(release, undefined)
    expect((yield* Fiber.join(first))._tag).toBe("Failure")
    expect((yield* app.snapshot("owner")).presentation).toBeNull()
    yield* app.beginCapture("owner", "next-speech")
    app.endCapture("owner", "next-speech")
  })
  return Effect.runPromise(program)
})
