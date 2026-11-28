import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { apiOrigin, G2Api, ServerEvent } from "./api"

const storage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

const respond = (status: number, body: string) => new Response(body, { status })

test("api origin is one exact HTTPS origin; only development permits HTTP loopback", () => {
  expect(apiOrigin("https://api.see-through.test/")).toBe(
    "https://api.see-through.test",
  )
  expect(apiOrigin("http://127.0.0.1:3000/", true)).toBe(
    "http://127.0.0.1:3000",
  )
  for (
    const bad of [
      ["http://api.see-through.test/", false],
      ["https://user:pass@api.test/", false],
      ["https://api.test/v1", false],
      ["https://api.test/?x=1", false],
      ["", false],
    ] as const
  ) expect(() => apiOrigin(bad[0] || undefined, bad[1])).toThrow()
})

test("wire decoders reject excess properties and authenticate session state strictly", async () => {
  let responses: Response[] = []
  const api = new G2Api(
    "https://api.test",
    storage(),
    () => {},
    async () => responses.shift()! as Response,
  )
  const state = {
    seq: 1,
    serverAt: 1,
    venues: [],
    accounts: [],
    positions: [],
    orders: [],
    review: null,
    receipt: null,
    presentation: null,
    news: [],
    alerts: [],
    readiness: [],
    intruder: true,
  }
  responses = [respond(200, JSON.stringify(state))]
  await expect(Effect.runPromise(api.snapshot())).rejects.toMatchObject({
    code: "TRANSPORT",
  })
  const { intruder: _dropped, ...clean } = state
  responses = [respond(200, JSON.stringify(clean))]
  expect((await Effect.runPromise(api.snapshot())).seq).toBe(1)
  // 401 clears the stored session so the next connect re-pairs instead of retrying stale auth.
  responses = [
    respond(401, JSON.stringify({ code: "AUTH_REQUIRED", message: "expired" })),
  ]
  await expect(Effect.runPromise(api.snapshot())).rejects.toBeDefined()
  expect(api.sessionToken).toBeNull()
})

test("server events decode with bounded transcript text and typed results", () => {
  const decode = (event: unknown) =>
    Schema.decodeUnknownSync(ServerEvent)(event, { onExcessProperty: "error" })
  const state = {
    seq: 1,
    serverAt: 1,
    venues: [],
    accounts: [],
    positions: [],
    orders: [],
    review: null,
    receipt: null,
    presentation: null,
    news: [],
    alerts: [],
    readiness: [],
  }
  expect(
    decode({ type: "state", seq: 1, requestId: null, serverAt: 1, state }).type,
  )
    .toBe("state")
  expect(decode({ type: "transcript", requestId: "r", text: "hello" }).type)
    .toBe("transcript")
  expect(
    decode({
      type: "result",
      requestId: "r",
      result: { kind: "question", text: "Which venue?" },
    })
      .type,
  )
    .toBe("result")
  expect(
    decode({
      type: "error",
      requestId: null,
      code: "MODEL_TIMEOUT",
      message: "late",
    })
      .type,
  )
    .toBe("error")
  expect(() =>
    decode({ type: "transcript", requestId: "r", text: "x".repeat(4001) })
  )
    .toThrow()
  expect(() => decode({ type: "unknown", extra: true })).toThrow()
})
