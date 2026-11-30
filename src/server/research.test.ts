/** @effect-diagnostics asyncFunction:skip-file */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import type {
  Account,
  BrokerAdapter,
  Intent,
} from "../../packages/contracts/src/broker"
import {
  HistoryData,
  type MarketDataService,
  PresentationSelection,
} from "../../packages/contracts/src/research"
import {
  createModel,
  type ModelClient,
  type ModelFetch,
  type ModelReply,
  readProviderJson,
} from "./model"
import {
  createResearch,
  type ResearchDependencies,
  ToolResultRegistry,
} from "./research"
import { createStt, pcmToWav } from "./stt"
import { createVoice } from "./voice"

const instrument = {
  venue: "okx",
  id: "BTC-USDT",
  symbol: "BTC",
  name: "Bitcoin",
  kind: "spot" as const,
  quantityUnit: "base_asset" as const,
  priceCurrency: "USDT",
  settlementCurrency: "USDT",
  tickSize: "0.1",
  lotSize: "0.01",
  minQuantity: "0.01",
  contractValue: "1",
  contractValueCurrency: "BTC",
  option: null,
  orderTypes: ["limit" as const],
}
const history = {
  instrument,
  currency: "USDT",
  range: "1m" as const,
  interval: "1d" as const,
  volumeUnit: "BTC",
  timezone: "UTC",
  session: "24x7",
  adjustment: "none" as const,
  mode: "delayed" as const,
  sourceAt: 172800000,
  receivedAt: 172800001,
  partial: true,
  bars: [{
    at: 0,
    open: "10.00000000001",
    high: "12",
    low: "9",
    close: "11",
    volume: null,
  }, {
    at: 172800000,
    open: "11",
    high: "12",
    low: "10",
    close: "12",
    volume: "2",
  }],
}
function registry(receivedAt = history.receivedAt) {
  const r = new ToolResultRegistry("session", "turn", () => "result")
  r.add({
    kind: "history",
    data: history,
    provider: "okx",
    venue: "okx",
    instruments: [{ venue: instrument.venue, id: instrument.id }],
    sourceAt: history.sourceAt,
    receivedAt,
    mode: "delayed",
    currency: "USDT",
    units: ["BTC"],
    coverage: "1m/1d",
  })
  return r
}
describe("research provenance", () => {
  it("hydrates exact decimals, gaps and source mode without invented points", () => {
    const result = registry().hydrate({
      kind: "chart",
      resultId: "result",
      itemIds: [],
    })
    expect(result.kind).toBe("chart")
    if (result.kind !== "chart") throw new Error("Expected chart")
    expect(result.dataset.bars).toEqual(history.bars)
    expect(result.gaps).toEqual([172800000])
    expect(result.dataset.mode).toBe("delayed")
    expect(result.dataset.partial).toBe(true)
  })
  it("rejects invented results, citations, component mismatches and executable props", () => {
    const r = registry()
    expect(() =>
      r.hydrate({ kind: "chart", resultId: "other-turn", itemIds: [] })
    )
      .toThrow()
    expect(() =>
      r.hydrate({
        kind: "summary",
        resultIds: ["result"],
        sourceIds: ["invented"],
      })
    )
      .toThrow()
    expect(() =>
      r.hydrate({ kind: "options", resultId: "result", itemIds: [] })
    )
      .toThrow()
    expect(() =>
      Schema.decodeUnknownSync(PresentationSelection)({
        kind: "chart",
        resultId: "result",
        itemIds: [],
        svg: "<script>",
      }, { onExcessProperty: "error" })
    )
      .toThrow()
    expect(() =>
      new ToolResultRegistry("other-session", "turn", () => "not-current")
        .hydrate({ kind: "chart", resultId: "result", itemIds: [] })
    )
      .toThrow()
  })
  it("rejects market data received after its server-owned result timestamp", () => {
    expect(() => registry(history.receivedAt - 1))
      .toThrow("Market data timestamp is in the future")
  })
  it("rejects future timestamps inside discovery quotes and holdings", () => {
    const receivedAt = history.receivedAt
    const metadata = {
      provider: "okx",
      venue: "okx",
      instruments: [{ venue: "okx", id: instrument.id }],
      sourceAt: null,
      receivedAt,
      mode: "delayed" as const,
      currency: "USDT",
      units: ["BTC"],
      coverage: "test",
    }
    const quote = {
      instrument: { venue: "okx", id: instrument.id },
      bid: "10",
      ask: "11",
      last: "10",
      currency: "USDT",
      mode: "delayed" as const,
      sourceAt: null,
      receivedAt: receivedAt + 1,
      marketOpen: true,
    }
    const r = new ToolResultRegistry("session", "turn", () => "result")
    expect(() =>
      r.add({
        ...metadata,
        kind: "discovery",
        data: {
          venue: "okx",
          kind: "spot",
          metric: "volume",
          window: "24h",
          universe: "BTC spot",
          mode: "delayed",
          sourceAt: null,
          receivedAt,
          items: [{
            instrument,
            value: "1",
            unit: "BTC",
            reason: null,
            quote,
            volume: null,
            openInterest: null,
            greeks: null,
          }],
        },
      })
    )
      .toThrow("Invalid discovery quote timestamps")
    expect(() =>
      r.add({
        ...metadata,
        kind: "positions",
        data: [{
          instrument,
          quantity: "1",
          averageCost: null,
          unrealizedPnl: null,
          greeks: null,
          receivedAt: receivedAt + 1,
        }],
      })
    )
      .toThrow("Broker data timestamp is in the future")
    expect(() =>
      r.add({
        ...metadata,
        kind: "orders",
        data: [{
          venue: "okx",
          accountId: "test",
          instrument: { venue: "okx", id: instrument.id },
          clientOrderId: "client",
          venueOrderId: "order",
          status: "working",
          requestedQuantity: "1",
          filledQuantity: "0",
          remainingQuantity: "1",
          averageFillPrice: null,
          updatedAt: receivedAt + 1,
          reason: null,
        }],
      })
    )
      .toThrow("Broker data timestamp is in the future")
  })
  it("rejects duplicate/reversed bars, future bars and impossible OHLC", () => {
    const decode = Schema.decodeUnknownSync(HistoryData)
    expect(() => decode({ ...history, bars: [...history.bars].reverse() }))
      .toThrow()
    expect(() =>
      decode({ ...history, bars: [history.bars[0], history.bars[0]] })
    )
      .toThrow()
    expect(() =>
      decode({ ...history, bars: [{ ...history.bars[0], high: "10" }] })
    )
      .toThrow()
    expect(() => decode({ ...history, receivedAt: 1 })).toThrow()
  })
})
describe("bounded audio", () => {
  const start = {
    type: "voice.start",
    requestId: "voice",
    sampleRate: 16000,
    channels: 1,
    format: "s16le",
  }
  it("rejects odd individual frames and discards incomplete audio", async () => {
    const v = createVoice()
    await Effect.runPromise(v.start(start))
    await expect(Effect.runPromise(v.frame(new Uint8Array([1]))))
      .rejects
      .toBeDefined()
    await expect(Effect.runPromise(v.end("voice"))).rejects.toBeDefined()
    await Effect.runPromise(v.start({ ...start, requestId: "next" }))
    expect(await Effect.runPromise(v.end("next"))).toEqual(new Uint8Array())
  })
  it("bounds wall time and byte count, cancels without concatenating utterances", async () => {
    let time = 0
    const v = createVoice({ now: () => time })
    await Effect.runPromise(v.start(start))
    await Effect.runPromise(v.frame(new Uint8Array(32000)))
    v.cancel("voice")
    await expect(Effect.runPromise(v.frame(new Uint8Array(2))))
      .rejects
      .toBeDefined()
    await Effect.runPromise(v.start(start))
    time = 30_001
    await expect(Effect.runPromise(v.frame(new Uint8Array(2))))
      .rejects
      .toBeDefined()
    await expect(Effect.runPromise(v.end("voice"))).rejects.toBeDefined()
    time = 0
    await Effect.runPromise(v.start(start))
    for (let i = 0; i < 30; i++) {
      await Effect.runPromise(v.frame(new Uint8Array(32000)))
    }
    await expect(Effect.runPromise(v.frame(new Uint8Array(2))))
      .rejects
      .toBeDefined()
  })
  it("allows bounded mic shutdown grace without accepting late audio", async () => {
    let time = 0
    const v = createVoice({ now: () => time })
    await Effect.runPromise(v.start(start))
    await Effect.runPromise(v.frame(new Uint8Array([1, 0])))
    time = 32_000
    expect(await Effect.runPromise(v.end("voice"))).toEqual(
      new Uint8Array([1, 0]),
    )
    await Effect.runPromise(v.start(start))
    time = 64_001
    await expect(Effect.runPromise(v.end("voice"))).rejects.toBeDefined()
    time = 0
    await Effect.runPromise(v.start(start))
    await Effect.runPromise(v.frame(new Uint8Array([2, 0])))
    v.cancel("voice")
    time = 9000
    await expect(Effect.runPromise(v.end("voice"))).rejects.toBeDefined()
  })
  it("wraps s16le PCM once with exact RIFF rates and sample bytes", () => {
    const wav = pcmToWav(new Uint8Array([0xff, 0x7f, 0, 0x80]))
    const view = new DataView(wav.buffer)
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF")
    expect(view.getUint32(4, true)).toBe(40)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint32(28, true)).toBe(32000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(wav.subarray(44)).toEqual(new Uint8Array([0xff, 0x7f, 0, 0x80]))
    expect(() => pcmToWav(new Uint8Array(960_002))).toThrow()
  })
  it("sends only private multipart WAV; silence never calls a provider", async () => {
    let calls = 0
    const stt = createStt({
      baseUrl: "http://stt:8000/v1",
      model: "configured",
    }, {
      fetch: (async (url, init) => {
        calls++
        expect(url).toBe("http://stt:8000/v1/audio/transcriptions")
        expect(init?.signal).toBeDefined()
        const form = init?.body as FormData
        expect(form.get("model")).toBe("configured")
        expect((form.get("file") as Blob).size).toBe(48)
        return Response.json({ text: "  buy fifteen  " })
      }) as ModelFetch,
    })
    expect(await Effect.runPromise(stt.transcribe(new Uint8Array()))).toBe("")
    expect(calls).toBe(0)
    expect(await Effect.runPromise(stt.transcribe(new Uint8Array(4)))).toBe(
      "buy fifteen",
    )
    expect(calls).toBe(1)
  })
})
describe("model completion compatibility", () => {
  const config = {
    baseUrl: "https://configured.example/v1",
    apiKey: "fixture-only",
    model: "configured",
  }
  it("accepts an ordinary text response with nullable tool calls", async () => {
    const model = createModel(config, {
      fetch: async () =>
        Response.json({
          choices: [{
            message: { content: "A real response fixture", tool_calls: null },
          }],
        }),
    })
    expect(await Effect.runPromise(model.complete([], []))).toEqual({
      content: "A real response fixture",
      tool_calls: [],
    })
  })
  it("does not disguise malformed tool calls as a transport failure", async () => {
    const model = createModel(config, {
      fetch: async () =>
        Response.json({
          choices: [{ message: { content: null, tool_calls: [{}] } }],
        }),
    })
    await expect(Effect.runPromise(model.complete([], [])))
      .rejects
      .toMatchObject({ code: "MODEL_SCHEMA" })
  })
  it("rejects malformed provider JSON as a schema failure, not a fake completion", async () => {
    const model = createModel(config, {
      fetch: async () =>
        new Response("provider unavailable", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    })
    await expect(Effect.runPromise(model.complete([], [])))
      .rejects
      .toMatchObject({ code: "PROVIDER_SCHEMA" })
  })
  it("distinguishes the provider deadline from invalid model output", async () => {
    const model = createModel(config, {
      fetch: async () => {
        throw new DOMException("deadline", "TimeoutError")
      },
    })
    await expect(Effect.runPromise(model.complete([], [])))
      .rejects
      .toMatchObject({ code: "MODEL_TIMEOUT" })
  })
  it("unwraps one markdown fence around a JSON-only final reply", async () => {
    const model = createModel(config, {
      fetch: async () =>
        Response.json({
          choices: [{
            message: {
              content:
                "```json\n{\n  \"kind\": \"text\",\n  \"text\": \"ok\"\n}\n```",
              tool_calls: null,
            },
          }],
        }),
    })
    const reply = await Effect.runPromise(model.complete([], []))
    expect(JSON.parse(reply.content!)).toEqual({ kind: "text", text: "ok" })
  })
  it.each(["{ }", "{\n}"])(
    "accepts valid empty readiness arguments %j",
    async args => {
      const model = createModel(config, {
        fetch: async () =>
          Response.json({
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: "probe",
                  type: "function",
                  function: { name: "readiness_probe", arguments: args },
                }],
              },
            }],
          }),
      })
      await expect(Effect.runPromise(model.probe!())).resolves.toBeUndefined()
    },
  )
  it.each(["[]", "{\"extra\":true}", "not-json"])(
    "rejects invalid readiness arguments %j",
    async args => {
      const model = createModel(config, {
        fetch: async () =>
          Response.json({
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: "probe",
                  type: "function",
                  function: { name: "readiness_probe", arguments: args },
                }],
              },
            }],
          }),
      })
      await expect(Effect.runPromise(model.probe!())).rejects.toMatchObject({
        code: "MODEL_SETUP",
      })
    },
  )
})

describe("hostile model transport", () => {
  it("never substitutes configuration or accepts malformed tool payloads", async () => {
    let calls = 0
    const missing = createModel({ baseUrl: "", apiKey: "", model: "" }, {
      fetch: (async () => {
        calls++
        return Response.json({})
      }) as ModelFetch,
    })
    await expect(Effect.runPromise(missing.complete([], [])))
      .rejects
      .toBeDefined()
    expect(calls).toBe(0)
    const hostile = createModel({
      baseUrl: "https://configured.example/v1",
      apiKey: "server-only",
      model: "configured",
    }, {
      fetch: (async (_url, init) => {
        expect(init?.signal).toBeDefined()
        return Response.json({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: "bad",
                type: "function",
                function: { name: "present", arguments: "{}", html: "hostile" },
              }],
            },
          }],
        })
      }) as ModelFetch,
    })
    await expect(Effect.runPromise(hostile.complete([], [])))
      .rejects
      .toBeDefined()
  })
})

describe("research tool loop authority", () => {
  function harness(
    replies: readonly {
      content: string | null
      tool_calls: readonly {
        id: string
        type: "function"
        function: { name: string; arguments: string }
      }[]
    }[],
  ) {
    let accountReads = 0
    let proposals = 0
    let writes = 0
    const unavailable = () => Effect.die("Unexpected broker method")
    const broker: BrokerAdapter = {
      capabilities: {
        venue: "okx",
        label: "OKX demo",
        environment: "demo",
        kinds: ["spot"],
        canRead: true,
        canPlace: true,
        canCancel: true,
      },
      connect: unavailable,
      disconnect: unavailable,
      search: unavailable,
      quote: unavailable,
      positions: unavailable,
      orders: unavailable,
      preview: unavailable,
      reconcile: unavailable,
      account: () => {
        accountReads++
        return Effect.succeed({
          venue: "okx",
          accountId: "owned",
          environment: "demo",
          equity: null,
          dayPnl: null,
          available: [],
          receivedAt: 1,
        })
      },
      submit: () => {
        writes++
        return unavailable()
      },
      cancel: () => {
        writes++
        return unavailable()
      },
    }
    let round = 0
    const app = createResearch({
      runtimePrompt:
        "Offline research authority test. Never confirm broker writes.",
      brokers: new Map([["okx", broker]]),
      markets: new Map(),
      model: {
        complete: () =>
          Effect.succeed(
            replies[round++] ?? { content: "invalid", tool_calls: [] },
          ),
      },
      propose: () => {
        proposals++
        return unavailable()
      },
      setAlert: unavailable,
    })
    return { app, counts: () => ({ accountReads, proposals, writes }) }
  }
  it("rejects unknown confirm tools and spoken yes cannot submit", async () => {
    const h = harness([{
      content: null,
      tool_calls: [{
        id: "call",
        type: "function",
        function: { name: "confirm", arguments: "{}" },
      }],
    }])
    await expect(
      Effect.runPromise(h
        .app
        .respond("owner", { text: "yes", venue: "okx", requestId: "turn" })),
    )
      .rejects
      .toBeDefined()
    expect(h.counts()).toEqual({ accountReads: 0, proposals: 0, writes: 0 })
  })
  it("enforces the eight-call ceiling before executing a ninth read", async () => {
    const replies = [0, 1, 2].map(round => ({
      content: null,
      tool_calls: [0, 1, 2].map(i => ({
        id: `${round}:${i}`,
        type: "function" as const,
        function: { name: "get_account", arguments: "{\"venue\":\"okx\"}" },
      })),
    }))
    const h = harness(replies)
    await expect(
      Effect.runPromise(h
        .app
        .respond("owner", {
          text: "Account?",
          venue: "okx",
          requestId: "turn",
        })),
    )
      .rejects
      .toBeDefined()
    expect(h.counts()).toEqual({ accountReads: 6, proposals: 0, writes: 0 })
  })
  it("fails malformed tool JSON without provider reads or a text fallback", async () => {
    const h = harness([{
      content: null,
      tool_calls: [{
        id: "call",
        type: "function",
        function: { name: "get_account", arguments: "{not-json}" },
      }],
    }])
    await expect(
      Effect.runPromise(h
        .app
        .respond("owner", {
          text: "Account?",
          venue: "okx",
          requestId: "turn",
        })),
    )
      .rejects
      .toBeDefined()
    expect(h.counts()).toEqual({ accountReads: 0, proposals: 0, writes: 0 })
  })
})

describe("STT completion bounds", () => {
  it("times out a stalled provider and aborts its in-flight request", async () => {
    let observed: AbortSignal | undefined
    const stt = createStt({
      baseUrl: "https://configured.example/v1",
      model: "configured",
    }, {
      fetch: (async (_url, init) => {
        observed = init?.signal ?? undefined
        const { promise, reject } = Promise.withResolvers<Response>()
        observed?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        )
        return await promise
      }) as ModelFetch,
      timeoutMs: 25,
    })
    const pending = Effect.runPromise(stt.transcribe(new Uint8Array([1, 0])))
    // Exercise the actual Effect clock; do not infer cancellation from a mocked boolean.
    await expect(pending).rejects.toMatchObject({ code: "STT_TIMEOUT" })
    expect(observed?.aborted).toBe(true)
  })
})

describe("network cancellation", () => {
  it("aborts the configured model request when the owning Effect is canceled", async () => {
    let observed: AbortSignal | undefined
    const model = createModel({
      baseUrl: "https://configured.example/v1",
      apiKey: "private",
      model: "configured",
    }, {
      fetch: (async (_url, init) => {
        observed = init?.signal ?? undefined
        const { promise, reject } = Promise.withResolvers<Response>()
        if (observed?.aborted) reject(new Error("aborted"))
        else {observed?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          )}
        return await promise
      }) as ModelFetch,
    })
    const controller = new AbortController()
    const pending = Effect.runPromise(model.complete([], []), {
      signal: controller.signal,
    })
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toBeDefined()
    expect(observed?.aborted).toBe(true)
  })
  it("rejects oversized provider JSON rather than buffering unbounded output", async () => {
    await expect(readProviderJson(new Response("\"01234567890123456789\""), 8))
      .rejects
      .toMatchObject({ code: "PROVIDER_BOUNDS" })
  })
})

const call = (
  name: string,
  args: unknown,
  id = `call-${name}`,
): ModelReply => ({
  content: null,
  tool_calls: [{
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  }],
})
describe("automatic voice routing and grounded terminal actions", () => {
  function scripted(replies: readonly ModelReply[]): ModelClient {
    let round = 0
    return {
      complete: () =>
        replies[round]
          ? Effect.succeed(replies[round++]!)
          : Effect.die("Unexpected model turn"),
    }
  }
  function fixture(model: ModelClient, options: {
    venues?: readonly string[]
    search?: BrokerAdapter["search"]
    history?: MarketDataService["history"]
    manageNews?: ResearchDependencies["manageNews"]
    quote?: BrokerAdapter["quote"]
    available?: Account["available"]
  } = {}) {
    let reads = 0, writes = 0, proposals = 0, time = history.receivedAt + 1
    const searches: string[] = []
    const intents: Intent[] = []
    const unavailable = () => Effect.die("Unexpected provider operation")
    const brokers = new Map<string, BrokerAdapter>()
    for (const venue of options.venues ?? ["okx"]) {
      brokers.set(venue, {
        capabilities: {
          venue,
          label: venue,
          environment: "demo",
          kinds: ["spot"],
          canRead: true,
          canPlace: true,
          canCancel: true,
        },
        connect: unavailable,
        disconnect: unavailable,
        quote: options.quote ?? unavailable,
        preview: unavailable,
        reconcile: unavailable,
        search: input => {
          searches.push(`${venue}:${input.text}`)
          return options.search
            ? options.search(input)
            : Effect.succeed([{ ...instrument, venue }])
        },
        positions: () => Effect.succeed([]),
        orders: () => Effect.succeed([]),
        account: () => {
          reads++
          return Effect.succeed({
            venue,
            accountId: "personal",
            environment: "demo",
            equity: null,
            dayPnl: null,
            available: options.available ?? [],
            receivedAt: 1,
          })
        },
        submit: () => {
          writes++
          return unavailable()
        },
        cancel: () => {
          writes++
          return unavailable()
        },
      })
    }
    const research = createResearch({
      runtimePrompt:
        "Resolve only permitted demo venues. Never execute a trade.",
      brokers,
      model,
      markets: new Map([["okx", {
        capabilities: {
          venue: "okx",
          history: true,
          discovery: false,
          optionChains: false,
          coverage: "test",
        },
        history: options.history ?? (() => Effect.succeed(history)),
        discover: unavailable,
      }]]),
      propose: (_sessionId, intent) => {
        proposals++
        intents.push(intent)
        return Effect.succeed({
          id: "review",
          token: "token",
          ticketHash: "hash",
          expiresAt: time + 60_000,
          createdAt: time,
          venue: intent.instrument.venue,
          accountSuffix: "demo",
          environment: "demo",
          kind: intent.kind,
          order: null,
          cancel: null,
          preview: null,
          warnings: [],
          defaultChoice: "NO",
        })
      },
      ...(options.manageNews ? { manageNews: options.manageNews } : {}),
      setAlert: unavailable,
      searchNews: ({ assetIds }) =>
        Effect.succeed([{
          id: "news",
          assets: assetIds,
          headline: "Bitcoin filing",
          summary: "Verified issuer filing",
          sources: [{
            id: "source",
            url: "https://issuer.example/filing",
            publisher: "Issuer",
            publishedAt: null,
            retrievedAt: time,
          }],
          discoveredAt: time,
        }]),
      now: () => time,
    })
    return {
      research,
      searches,
      intents,
      counts: () => ({ reads, writes, proposals }),
      advance: (ms: number) => {
        time += ms
      },
    }
  }
  it("sizes a recommendation from the facts read and drafts exactly that order on agreement", async () => {
    const ref = { venue: "okx", id: instrument.id }
    const f = fixture(
      scripted([
        call("get_account", { venue: "okx" }),
        {
          content: null,
          tool_calls: [
            ...call("search_instruments", { venue: "okx", query: ref.id })
              .tool_calls,
            ...call("get_quote", ref).tool_calls,
          ],
        },
        call("recommend", {
          instrument: ref,
          reason: "Up 99% today, the most liquid pair.",
        }),
      ]),
      {
        available: [{ amount: "500000", currency: "USDT" }],
        quote: () =>
          Effect.succeed({
            instrument: ref,
            bid: "10",
            ask: "11",
            last: "10",
            currency: "USDT",
            mode: "live",
            sourceAt: null,
            receivedAt: history.receivedAt,
            marketOpen: true,
          }),
      },
    )
    const recommended = await Effect.runPromise(f.research.respond("session", {
      text: "How much bitcoin should I buy?",
      venue: "okx",
      requestId: "recommend",
    }))
    expect(recommended.kind).toBe("question")
    if (recommended.kind !== "question") return
    // 5% of 500000 exceeds the cap; the model's own figure is dropped.
    expect(recommended.text).toContain("buy 1500 USDT")
    expect(recommended.text).toContain("limit 11")
    expect(recommended.text).not.toContain("99")
    expect(f.counts().proposals).toBe(0)
    const drafted = await Effect.runPromise(f.research.respond("session", {
      text: "Yes, draft it.",
      venue: "okx",
      requestId: "agree",
    }))
    expect(drafted.kind).toBe("proposal")
    expect(f.intents).toEqual([{
      kind: "place",
      instrument: ref,
      side: "buy",
      quantity: { kind: "budget", value: { amount: "1500", currency: "USDT" } },
      orderType: "limit",
      limitPrice: "11",
    }])
    expect(f.counts().writes).toBe(0)
  })
  it("refuses to recommend before this turn read the account and quote", async () => {
    const f = fixture(scripted([
      call("recommend", {
        instrument: { venue: "okx", id: instrument.id },
        reason: "Looks strong.",
      }),
      {
        content: JSON.stringify({ kind: "text", text: "Unavailable." }),
        tool_calls: [],
      },
    ]))
    const response = await Effect.runPromise(f.research.respond("session", {
      text: "What should I buy?",
      venue: "okx",
      requestId: "ungrounded",
    }))
    expect(response).toEqual({ kind: "text", text: "Unavailable." })
    expect(f.intents).toEqual([])
  })

  it("routes an explicit venue request and proposes a default-NO review without execution", async () => {
    const f = fixture(
      scripted([
        call("search_instruments", {
          venue: "okx",
          query: "BTC-USDT",
        }),
        call("propose_action", {
          intent: {
            kind: "place",
            instrument: { venue: "okx", id: "BTC-USDT" },
            side: "buy",
            quantity: { kind: "units", value: "0.1" },
            orderType: "limit",
            limitPrice: "50000",
          },
        }),
      ]),
    )
    const response = await Effect.runPromise(
      f.research.respond("session", {
        text: "draft a limit buy of BTC-USDT on okx",
        venue: "okx",
        requestId: "r1",
      }),
    )
    expect(response.kind).toBe("proposal")
    if (response.kind === "proposal") {
      expect(response.review.defaultChoice).toBe("NO")
    }
    expect(f.counts()).toMatchObject({ proposals: 1, writes: 0 })
  })
  it("resolves and reads a grounded chart in one ordered batch before a separate presentation", async () => {
    let round = 0
    const model = createModel({
      baseUrl: "https://configured.example/v1",
      apiKey: "fixture-only",
      model: "configured",
    }, {
      fetch: async (_url, init) => {
        const body = Schema.decodeUnknownSync(Schema.Struct({
          tools: Schema.Array(Schema.Struct({
            function: Schema.Struct({
              name: Schema.String,
              parameters: Schema.Struct({
                type: Schema.optional(Schema.String),
              }),
            }),
          })),
          messages: Schema.Array(
            Schema.Struct({
              role: Schema.String,
              content: Schema.NullOr(Schema.String),
              reasoning_content: Schema.optional(Schema.NullOr(Schema.String)),
            }),
          ),
        }))(JSON.parse(String(init?.body)))
        // OpenAI-compatible endpoints require object-shaped function parameters.
        if (
          body.tools.some(tool => tool.function.parameters.type !== "object")
        ) {
          return Response.json({ error: "Invalid function parameters" }, {
            status: 400,
          })
        }
        expect(body.tools.some(tool => tool.function.name === "select_venue"))
          .toBe(false)
        let previousAssistant: (typeof body.messages)[number] | undefined
        for (const message of body.messages) {
          if (message.role === "assistant") previousAssistant = message
        }
        if (
          round > 0
          && previousAssistant?.reasoning_content !== `reasoning-${round}`
        ) {
          return Response.json(
            { error: "Missing required tool continuation" },
            { status: 400 },
          )
        }
        let reply: ModelReply
        if (round++ === 0) {
          reply = {
            content: null,
            tool_calls: [
              ...call("search_instruments", {
                venue: "okx",
                query: "BTC-USDT",
              })
                .tool_calls,
              ...call("get_history", {
                instrument: { venue: "okx", id: "BTC-USDT" },
                range: "1m",
                interval: "1d",
              })
                .tool_calls,
            ],
          }
        } else {
          const result = Schema.decodeUnknownSync(
            Schema.Struct({
              id: Schema.String,
              data: Schema.Struct({ barCount: Schema.Number }),
            }),
          )(
            JSON.parse(body.messages.at(-1)!.content!),
          )
          expect(result.data.barCount).toBe(history.bars.length)
          expect(JSON.parse(body.messages.at(-1)!.content!)).not.toHaveProperty(
            "data.bars",
          )
          reply = call("present", {
            kind: "chart",
            resultId: result.id,
            itemIds: [],
          })
        }
        return Response.json({
          choices: [{
            message: { ...reply, reasoning_content: `reasoning-${round}` },
          }],
        })
      },
    })
    const f = fixture(model)
    const response = await Effect.runPromise(f.research.respond("session", {
      text: "Show the BTC-USDT chart on okx",
      venue: "auto",
      requestId: "chart",
    }))
    expect(response.kind).toBe("presentation")
    if (
      response.kind !== "presentation" || response.presentation.kind !== "chart"
    ) {
      throw new Error("Expected a grounded chart")
    }
    expect(response.presentation.dataset).toEqual(history)
    expect(response.presentation.gaps).toEqual([172800000])
    expect(round).toBe(2)
    expect(f.searches).toEqual(["okx:BTC-USDT"])
    expect(f.counts()).toEqual({ reads: 0, writes: 0, proposals: 0 })
  })
  it("stops an ordered chart batch at ambiguous search results before reading history", async () => {
    let historyReads = 0
    const f = fixture(
      scripted([{
        content: null,
        tool_calls: [
          ...call("search_instruments", {
            venue: "okx",
            query: "BTC-USDT",
          })
            .tool_calls,
          ...call("get_history", {
            instrument: { venue: "okx", id: "BTC-USDT" },
            range: "1m",
            interval: "1d",
          })
            .tool_calls,
        ],
      }]),
      {
        search: () =>
          Effect.succeed([instrument, { ...instrument, id: "BTC-USDC" }]),
        history: () => {
          historyReads++
          return Effect.succeed(history)
        },
      },
    )
    const response = await Effect.runPromise(f.research.respond("session", {
      text: "Show the BTC-USDT chart on okx",
      venue: "okx",
      requestId: "ambiguous-chart",
    }))
    expect(response.kind).toBe("question")
    expect(historyReads).toBe(0)
    expect(f.counts()).toEqual({ reads: 0, writes: 0, proposals: 0 })
  })
  it("recovers from a read attempted before any search by resolving, then asks which listing", async () => {
    let historyReads = 0
    const f = fixture(
      scripted([
        call("get_history", {
          instrument: { venue: "okx", id: "BTC-USDT" },
          range: "1m",
          interval: "1d",
        }),
        call("search_instruments", { venue: "okx", query: "BTC" }),
      ]),
      {
        search: () =>
          Effect.succeed([instrument, { ...instrument, id: "BTC-USDC" }]),
        history: () => {
          historyReads++
          return Effect.succeed(history)
        },
      },
    )
    const response = await Effect.runPromise(f.research.respond("session", {
      text: "Show the Bitcoin chart on okx",
      venue: "okx",
      requestId: "recovered-chart",
    }))
    expect(response.kind).toBe("question")
    expect(historyReads).toBe(0)
  })
  it.each([
    { name: "unresolved", resolved: [] },
    { name: "different", resolved: [{ ...instrument, id: "BTC-USDC" }] },
  ])(
    "never reads a batched history ID after an $name search and lets the model recover",
    async ({ resolved }) => {
      let historyReads = 0
      const f = fixture(
        scripted([{
          content: null,
          tool_calls: [
            ...call("search_instruments", {
              venue: "okx",
              query: "BTC-USDT",
            })
              .tool_calls,
            ...call("get_history", {
              instrument: { venue: "okx", id: "BTC-USDT" },
              range: "1m",
              interval: "1d",
            })
              .tool_calls,
          ],
        }, {
          content: JSON.stringify({ kind: "question", text: "Which listing?" }),
          tool_calls: [],
        }]),
        {
          search: () => Effect.succeed(resolved),
          history: () => {
            historyReads++
            return Effect.succeed(history)
          },
        },
      )
      const response = await Effect.runPromise(f.research.respond("session", {
        text: "Show the BTC-USDT chart on okx",
        venue: "okx",
        requestId: "unresolved-chart",
      }))
      expect(response.kind).toBe("question")
      expect(historyReads).toBe(0)
      expect(f.counts()).toEqual({ reads: 0, writes: 0, proposals: 0 })
    },
  )
  it("rejects a chart presentation bundled with reads before any read executes", async () => {
    const f = fixture(scripted([{
      content: null,
      tool_calls: [
        ...call("search_instruments", {
          venue: "okx",
          query: "BTC-USDT",
        })
          .tool_calls,
        ...call("get_history", {
          instrument: { venue: "okx", id: "BTC-USDT" },
          range: "1m",
          interval: "1d",
        })
          .tool_calls,
        ...call("present", {
          kind: "chart",
          resultId: "invented-before-read",
          itemIds: [],
        })
          .tool_calls,
      ],
    }]))
    await expect(Effect.runPromise(f.research.respond("session", {
      text: "Show the BTC-USDT chart on okx",
      venue: "okx",
      requestId: "mixed-chart",
    })))
      .rejects
      .toMatchObject({ code: "MODEL_SCHEMA" })
    expect(f.searches).toEqual([])
    expect(f.counts()).toEqual({ reads: 0, writes: 0, proposals: 0 })
  })
})
