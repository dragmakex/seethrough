/** @effect-diagnostics asyncFunction:skip-file */
/** @effect-diagnostics globalTimers:skip-file */
/** @effect-diagnostics processEnv:skip-file */
// Native process entry owns environment loading, shutdown callbacks and the disposed monitor timer.
// Preserve the default Bun preset's initialization, including Vite SSR service registration.
import "#nitro-internal-pollyfills"
import { serve } from "bun"
import * as Effect from "effect/Effect"
import * as ManagedRuntime from "effect/ManagedRuntime"
import { useNitroApp } from "nitro/app"
import type { SocketData } from "./events"
import { PlatformRuntime, runtimeLayer } from "./runtime"

// Process boundary: one Bun server owns Nitro SSR, Effect HTTP, native WS and SQLite.
const managed = ManagedRuntime.make(runtimeLayer(process.env))
const platform = await managed.runPromise(Effect.gen(function*() {
  return yield* PlatformRuntime
}))
const nitro = useNitroApp()
const server = serve<SocketData>({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  maxRequestBodySize: 65_536,
  // Seconds. Bun's 10-second default drops slow bounded requests mid-flight; this must exceed the longest one, the 55-second news invocation.
  idleTimeout: 60,
  fetch(request, bun) {
    const path = new URL(request.url).pathname
    if (path === "/v1/events") {
      const origin = request.headers.get("origin")
      if (!origin || !platform.origins.has(origin)) {
        return new Response("Origin not allowed", { status: 403 })
      }
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 })
      }
      if (bun.upgrade(request, { data: platform.events.data() })) return
      return new Response("WebSocket upgrade failed", { status: 400 })
    }
    if (
      path.startsWith("/v1/")
      || path.startsWith("/internal/")
      || path === "/healthz"
    ) {
      // Only the local reverse proxy may supply the connecting browser's address.
      const peer = bun.requestIP(request)?.address ?? "unknown"
      const proxied = peer === "127.0.0.1" || peer === "::1"
        ? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
        : undefined
      platform.source.set(request, proxied || peer)
      return platform.handler(request)
    }
    return nitro.fetch(request)
  },
  websocket: platform.events.websocket,
})
// Owner CLI intentionally displays only the short-lived single-use pairing challenge.
// @effect-diagnostics-next-line globalConsole:off
console.info(
  `SeeThrough owner pairing code: ${platform.pairing.code} (five minutes, one use)`,
)
let refreshing = false
const timer = setInterval(() => {
  if (refreshing) return
  refreshing = true
  void managed
    .runPromise(platform.tick().pipe(Effect.catch(() => Effect.void)))
    .finally(() => {
      refreshing = false
    })
}, 2000)
let stopping = false
const shutdown = async () => {
  if (stopping) return
  stopping = true
  clearInterval(timer)
  platform.events.close()
  await server.stop(false)
  await managed.dispose()
}
process.once("SIGTERM", () => {
  void shutdown()
})
process.once("SIGINT", () => {
  void shutdown()
})
export default server
