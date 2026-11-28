import { fileURLToPath } from "node:url"
import { defineConfig, loadEnv } from "vite"

export default defineConfig(({ command, mode }) => {
  const root = fileURLToPath(new URL("./", import.meta.url))
  const repository = fileURLToPath(new URL("../../", import.meta.url))
  const env = loadEnv(mode, repository, "VITE_API_BASE_URL")
  const configured = process.env.VITE_API_BASE_URL ?? env.VITE_API_BASE_URL
  if (!configured) {
    throw new Error(
      "VITE_API_BASE_URL is required; no package is generated without a configured public origin",
    )
  }
  const origin = new URL(configured)
  const developmentLoopback = command === "serve"
    && origin.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
  if (
    (!developmentLoopback && origin.protocol !== "https:")
    || origin.username
    || origin.password
    || origin.pathname !== "/"
    || origin.search
    || origin.hash
  ) {
    throw new Error(
      "VITE_API_BASE_URL must be an exact public HTTPS origin; only dev serving permits HTTP loopback",
    )
  }
  if (
    command === "build"
    && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
  ) {
    throw new Error(
      "Packaged builds require a configured public HTTPS backend, not loopback",
    )
  }
  const websocket = new URL(origin.origin)
  websocket.protocol = origin.protocol === "https:" ? "wss:" : "ws:"
  const manifest = {
    package_id: "app.seethrough.g2",
    edition: "202601",
    name: "SeeThrough",
    version: "0.1.0",
    min_sdk_version: "0.0.16",
    entrypoint: "index.html",
    permissions: [
      {
        name: "g2-microphone",
        desc:
          "Capture a deliberate push-to-talk research request through the glasses microphone, at most eight seconds.",
      },
      {
        name: "network",
        desc:
          "Pair with the owner's backend and receive authenticated research, account state, voice transcription and news.",
        whitelist: [origin.origin, websocket.origin],
      },
    ],
    supported_languages: ["en"],
  }
  return {
    root,
    publicDir: fileURLToPath(new URL("../../brand-kits/svg/", import.meta.url)),
    base: "./",
    envDir: repository,
    envPrefix: "VITE_API_BASE_URL",
    define: {
      "import.meta.env.VITE_API_BASE_URL": JSON.stringify(origin.origin),
    },
    server: { host: "0.0.0.0", port: 5173, strictPort: true },
    build: { target: "es2022", outDir: "dist", emptyOutDir: true },
    plugins: [{
      name: "see-through-package-inputs",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "app.json",
          source: JSON.stringify(manifest, null, 2) + "\n",
        })
      },
    }],
  }
})
