/** @effect-diagnostics asyncFunction:skip-file */
// OpenAI-compatible fetch and response-stream adapter; domain callers receive Effects.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { PlatformError } from "../../packages/contracts/src/errors"
import { encodeJson, parseJson } from "./json"

export type ModelFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>
export interface ModelToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: string }
}
export interface ModelMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string | null
  readonly reasoning_content?: string | null | undefined
  readonly tool_call_id?: string
  readonly tool_calls?: readonly ModelToolCall[]
}
export interface ModelTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Record<string, unknown>
    readonly strict?: boolean
  }
}
export interface ModelReply {
  readonly content: string | null
  readonly reasoning_content?: string | null | undefined
  readonly tool_calls: readonly ModelToolCall[]
}
export interface ModelClient {
  readonly complete: (
    messages: readonly ModelMessage[],
    tools: readonly ModelTool[],
  ) => Effect.Effect<ModelReply, PlatformError>
  readonly probe?: () => Effect.Effect<void, PlatformError>
}
const Call = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  type: Schema.Literal("function"),
  function: Schema.Struct({
    name: Schema.String.check(Schema.isMaxLength(100)),
    arguments: Schema.String.check(Schema.isMaxLength(16000)),
  }),
})
const Reply = Schema.Struct({
  content: Schema.NullOr(Schema.String.check(Schema.isMaxLength(16000))),
  reasoning_content: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(64000))),
  ),
  tool_calls: Schema.Array(Call).check(Schema.isMaxLength(8)),
})
// Instruct models often wrap a JSON-only final reply in one markdown fence; callers still validate the payload strictly.
const fenced = /^\s*```[a-z]*[ \t]*\n([\s\S]*?)\n?[ \t]*```\s*$/i
/** Transport helper shared with STT; cancels oversized JSON before buffering it. */
export async function readProviderJson(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  if (!response.body) {
    throw new PlatformError({
      code: "PROVIDER_SCHEMA",
      message: "Missing provider response body",
    })
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxBytes) {
        throw new PlatformError({
          code: "PROVIDER_BOUNDS",
          message: "Provider response exceeded its byte limit",
        })
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    try {
      return parseJson(text + decoder.decode()) as unknown
    } catch {
      throw new PlatformError({
        code: "PROVIDER_SCHEMA",
        message: "Provider response was not valid JSON",
      })
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
export function createModel(
  config: { baseUrl: string; apiKey: string; model: string },
  deps: { fetch?: ModelFetch } = {},
): ModelClient {
  let endpoint: string | undefined
  try {
    const url = new URL(config.baseUrl)
    if (
      (url.protocol === "https:" || url.protocol === "http:")
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && config.apiKey.trim()
      && config.model.trim()
    ) endpoint = `${url.href.replace(/\/$/, "")}/chat/completions`
  } catch { /* reported as typed setup failure on use */ }
  const complete: ModelClient["complete"] = (messages, tools) =>
    Effect.tryPromise({
      try: async signal => {
        if (!endpoint) {
          throw new PlatformError({
            code: "MODEL_SETUP",
            message:
              "Configure SWISSAI_BASE_URL, SWISSAI_API_KEY and SWISSAI_MODEL",
          })
        }
        const response = await (deps.fetch ?? fetch)(endpoint, {
          method: "POST",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.apiKey}`,
          },
          body: encodeJson({
            model: config.model,
            messages,
            ...(tools.length ? { tools, tool_choice: "auto" } : {}),
            stream: false,
          }),
        })
        if (!response.ok) {
          throw new PlatformError({
            code: "MODEL_PROVIDER",
            message: `Model endpoint returned HTTP ${response.status}`,
          })
        }
        const raw = await readProviderJson(response, 256000)
        if (
          typeof raw !== "object"
          || raw === null
          || !("choices" in raw)
          || !Array.isArray(raw.choices)
          || raw.choices.length !== 1
        ) {
          throw new PlatformError({
            code: "MODEL_SCHEMA",
            message: "Invalid model completion",
          })
        }
        const choice: unknown = raw.choices[0]
        if (
          typeof choice !== "object"
          || choice === null
          || !("message" in choice)
          || typeof choice.message !== "object"
          || choice.message === null
        ) {
          throw new PlatformError({
            code: "MODEL_SCHEMA",
            message: "Missing model message",
          })
        }
        const message = choice.message
        try {
          const reply = Schema.decodeUnknownSync(Reply)({
            content: "content" in message ? message.content ?? null : null,
            ...("reasoning_content" in message
              ? { reasoning_content: message.reasoning_content }
              : {}),
            tool_calls: "tool_calls" in message ? message.tool_calls ?? [] : [],
          }, { onExcessProperty: "error" })
          const unfenced = reply.content === null
            ? null
            : fenced.exec(reply.content)?.[1]
          return unfenced === null || unfenced === undefined
            ? reply
            : { ...reply, content: unfenced }
        } catch {
          throw new PlatformError({
            code: "MODEL_SCHEMA",
            message: "Model message has invalid content or tool calls",
          })
        }
      },
      catch: error =>
        Schema.is(PlatformError)(error)
          ? error
          : new PlatformError({
            code: error instanceof Error && error.name === "TimeoutError"
              ? "MODEL_TIMEOUT"
              : "MODEL_TRANSPORT",
            message: error instanceof Error && error.name === "TimeoutError"
              ? "Model request exceeded its 20-second deadline"
              : "Model request failed or returned invalid output",
          }),
    })
  return {
    complete,
    probe: () =>
      Effect.gen(function*() {
        // Same shape as research turns: system policy plus a user turn. Some chat templates never call tools for a lone system message.
        const reply = yield* complete([{
          role: "system",
          content: "Readiness check. Use the supplied read-only tool.",
        }, {
          role: "user",
          content: "Call readiness_probe exactly once with empty arguments.",
        }], [{
          type: "function",
          function: {
            name: "readiness_probe",
            description: "Read-only tool compatibility check",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
              required: [],
            },
            strict: true,
          },
        }])
        yield* Effect.try({
          try: () => {
            if (
              reply.tool_calls.length !== 1
              || reply.tool_calls[0]!.function.name !== "readiness_probe"
            ) throw new Error("Expected the readiness tool")
            const args: unknown = parseJson(
              reply.tool_calls[0]!.function.arguments,
            )
            if (
              typeof args !== "object"
              || args === null
              || Array.isArray(args)
              || Object.keys(args).length !== 0
            ) throw new Error("Expected empty readiness arguments")
          },
          catch: () =>
            new PlatformError({
              code: "MODEL_SETUP",
              message: "Configured model did not demonstrate tool support",
            }),
        })
      }),
  }
}
