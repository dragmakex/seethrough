/** @effect-diagnostics asyncFunction:skip-file */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import type { BrokerAdapter } from "../../packages/contracts/src/broker"
import {
  HistoryData,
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
function registry() {
  const r = new ToolResultRegistry("session", "turn", () => "result")
  r.add({
    kind: "history",
    data: history,
    provider: "okx",
    venue: "okx",
    instruments: [{ venue: instrument.venue, id: instrument.id }],
    sourceAt: history.sourceAt,
    receivedAt: history.receivedAt,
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
    time = 8001
    await expect(Effect.runPromise(v.end("voice"))).rejects.toBeDefined()
    time = 0
    await Effect.runPromise(v.start(start))
    for (let i = 0; i < 8; i++) {
      await Effect.runPromise(v.frame(new Uint8Array(32000)))
    }
    await expect(Effect.runPromise(v.frame(new Uint8Array(2))))
      .rejects
      .toBeDefined()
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
    expect(() => pcmToWav(new Uint8Array(256002))).toThrow()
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

describe("automatic voice routing and grounded terminal actions", () => {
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
    manageNews?: ResearchDependencies["manageNews"]
  } = {}) {
    let reads = 0, writes = 0, proposals = 0, time = history.receivedAt + 1
    const searches: string[] = []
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
        quote: unavailable,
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
        history: () => Effect.succeed(history),
        discover: unavailable,
      }]]),
      propose: (_sessionId, intent) => {
        proposals++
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
      counts: () => ({ reads, writes, proposals }),
      advance: (ms: number) => {
        time += ms
      },
    }
  }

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
})
