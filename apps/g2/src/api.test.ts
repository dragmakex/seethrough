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

test("default fetch retains the browser receiver and never becomes a G2Api method call", async () => {
  const previous = globalThis.fetch
  let receivers = 0
  globalThis.fetch = function (this: unknown) {
    if (this !== globalThis) {
      throw new TypeError("Can only call Window.fetch on instances of Window")
    }
    receivers++
    return Promise.resolve(respond(200, "{}"))
  } as typeof fetch
  try {
    const api = new G2Api("https://api.test", storage(), () => {})
    expect(await Effect.runPromise(api.request("/v1/state", value => value)))
      .toEqual({})
    expect(receivers).toBe(1)
  } finally {
    globalThis.fetch = previous
  }
})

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

test("own OKX credentials cross only the POST boundary; only the tenant token is stored", async () => {
  const saved = storage()
  const credentials = {
    apiKey: "own-api-key",
    apiSecret: "own-secret",
    passphrase: "own-passphrase",
  }
  let posted: unknown
  let endpoint = ""
  const api = new G2Api(
    "https://api.test",
    saved as Storage,
    () => {},
    async (url, init) => {
      endpoint = String(url)
      posted = JSON.parse(String(init?.body))
      expect(init?.method).toBe("POST")
      return respond(200, JSON.stringify({ token: "tenant-id.session-token" }))
    },
  )
  await Effect.runPromise(api.connectOkx(credentials))
  expect(endpoint).toBe("https://api.test/v1/connect/okx")
  expect(posted).toEqual(credentials)
  expect(api.sessionToken).toBe("tenant-id.session-token")
  expect(saved.getItem("see-through.session")).toBe("tenant-id.session-token")
  for (const key of Object.keys(credentials)) {
    expect(saved.getItem(key)).toBeNull()
  }
  const restored = new G2Api("https://api.test", saved as Storage, () => {})
  expect(restored.sessionToken).toBe(api.sessionToken)
})

test("OKX validation and remote failures never expose credentials and 401 clears auth", async () => {
  const saved = storage()
  saved.setItem("see-through.session", "old.token")
  let unauthorized = 0
  let requests = 0
  const credentials = {
    apiKey: "private-key",
    apiSecret: "private-secret",
    passphrase: "private-passphrase",
  }
  const api = new G2Api(
    "https://api.test",
    saved as Storage,
    () => unauthorized++,
    async () => {
      requests++
      return respond(
        401,
        JSON.stringify({
          code: "BAD_KEYS",
          message: JSON.stringify(credentials),
        }),
      )
    },
  )
  for (
    const request of [
      { ...credentials, unexpected: "private-secret" },
      credentials,
    ]
  ) {
    try {
      await Effect.runPromise(api.connectOkx(request))
      throw new Error("Connection unexpectedly succeeded")
    } catch (error) {
      for (const secret of Object.values(credentials)) {
        expect(String(error)).not.toContain(secret)
      }
    }
  }
  expect(requests).toBe(1)
  expect(api.sessionToken).toBeNull()
  expect(saved.getItem("see-through.session")).toBeNull()
  expect(unauthorized).toBe(1)
})

test("OKX connection rejects unscoped tokens and excess response properties", async () => {
  for (
    const response of [{ token: "operator-token" }, {
      token: "tenant.token",
      apiSecret: "leaked",
    }]
  ) {
    const saved = storage()
    const api = new G2Api(
      "https://api.test",
      saved as Storage,
      () => {},
      async () => respond(200, JSON.stringify(response)),
    )
    await expect(
      Effect.runPromise(api
        .connectOkx({
          apiKey: "valid-api-key",
          apiSecret: "valid-secret",
          passphrase: "passphrase",
        })),
    )
      .rejects
      .toBeDefined()
    expect(saved.getItem("see-through.session")).toBeNull()
  }
})

test("forgetting a session revokes its authenticated bearer before clearing the device token", async () => {
  const saved = storage()
  saved.setItem("see-through.session", "tenant.session-token")
  let requestCount = 0
  const api = new G2Api(
    "https://api.test",
    saved as Storage,
    () => {},
    async (url, init) => {
      requestCount++
      expect(String(url)).toBe("https://api.test/v1/session")
      expect(init?.method).toBe("DELETE")
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer tenant.session-token",
      )
      expect(saved.getItem("see-through.session")).toBe("tenant.session-token")
      return respond(200, JSON.stringify({ ok: true }))
    },
  )
  await Effect.runPromise(api.revokeSession())
  expect(api.sessionToken).toBeNull()
  expect(saved.getItem("see-through.session")).toBeNull()
  await Effect.runPromise(api.revokeSession())
  expect(requestCount).toBe(1)
})

test("unconfirmed remote revocation still forgets the device token without claiming success", async () => {
  const saved = storage()
  saved.setItem("see-through.session", "tenant.session-token")
  const api = new G2Api(
    "https://api.test",
    saved as Storage,
    () => {},
    async () => {
      throw new Error("network unavailable")
    },
  )
  await expect(Effect.runPromise(api.revokeSession())).rejects.toMatchObject({
    code: "REVOCATION_UNCONFIRMED",
    message:
      "Session forgotten on this device; remote revocation could not be confirmed.",
  })
  expect(api.sessionToken).toBeNull()
  expect(saved.getItem("see-through.session")).toBeNull()
})

test("late failures and revocation from an old session cannot forget a newly connected account", async () => {
  for (const revoke of [false, true]) {
    const saved = storage()
    saved.setItem("see-through.session", "old.session")
    const pending = Promise.withResolvers<Response>()
    let unauthorized = 0
    let started = false
    const api = new G2Api("https://api.test", saved as Storage, () => unauthorized++, async (url, init) => {
      if (String(url).endsWith("/v1/connect/okx")) {
        return respond(200, JSON.stringify({ token: "new.session" }))
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer old.session")
      started = true
      return pending.promise
    })
    const previous = Effect.runPromise(revoke
      ? api.revokeSession()
      : api.request("/v1/state", value => value))
    expect(started).toBe(true)
    await Effect.runPromise(api.connectOkx({ apiKey: "demo-api-key", apiSecret: "demo-secret", passphrase: "demo-passphrase" }))
    pending.resolve(revoke
      ? respond(200, JSON.stringify({ ok: true }))
      : respond(401, JSON.stringify({ code: "AUTH_REQUIRED", message: "expired" })))
    if (revoke) await previous
    else await expect(previous).rejects.toMatchObject({ code: "AUTH_REQUIRED" })
    expect(api.sessionToken).toBe("new.session")
    expect(saved.getItem("see-through.session")).toBe("new.session")
    expect(unauthorized).toBe(0)
  }
})

test("enrollment retains only allowlisted failure codes, never remote messages", async () => {
  for (const code of ["SETUP", "RATE_LIMIT", "ACCOUNT_LIMIT", "PERMISSION", "BROKER_AUTH_REQUIRED"]) {
    const api = new G2Api("https://api.test", storage() as Storage, () => {}, async () =>
      respond(400, JSON.stringify({ code, message: "private-demo-secret" })))
    await expect(Effect.runPromise(api.connectOkx({ apiKey: "demo-api-key", apiSecret: "demo-secret", passphrase: "demo-passphrase" })))
      .rejects.toMatchObject({
        code: code === "BROKER_AUTH_REQUIRED" ? "CONNECTION_FAILED" : code,
        message: "Could not connect your OKX demo account. Check your credentials and try again.",
      })
  }
})
