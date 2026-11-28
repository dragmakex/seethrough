import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk"
import apertureSvg from "../../../brand-kits/svg/logo-mark-white.svg?raw"
import { apiOrigin, G2Api } from "./api"
import { apertureRaster } from "./raster"
import { type CompanionStatus, LensRuntime } from "./runtime"
import "./styles.css"

const status = document.querySelector<HTMLParagraphElement>("#status")!
const connection = document.querySelector<HTMLParagraphElement>("#connection")!
const pairForm = document.querySelector<HTMLFormElement>("#pair-form")!
const logout = document.querySelector<HTMLButtonElement>("#logout")!
const telegramSetup = document.querySelector<HTMLElement>("#telegram-setup")!
const telegramLink = document.querySelector<HTMLAnchorElement>(
  "#telegram-link",
)!
const telegramExpiry = document.querySelector<HTMLParagraphElement>(
  "#telegram-expiry",
)!
let runtime: LensRuntime | null = null
let pending = false
let pairExpiresAt = 0

function update(value: CompanionStatus): void {
  status.textContent = value.paired
    ? "Setup complete. Continue on your G2 glasses."
    : value.message
  connection.textContent = `${value.paired ? "Paired" : "Not paired"} · ${
    value.connected ? "authenticated connection" : "offline"
  } · ${
    value.nativeReady
      ? "SDK startup accepted; hardware delivery not proven"
      : "native startup pending"
  }`
  logout.disabled = !value.paired
  pairForm.hidden = value.paired
  if (!value.paired) {
    telegramSetup.hidden = true
    telegramLink.removeAttribute("href")
    pairExpiresAt = 0
  } else if (value.newsPairing && value.newsPairing.expiresAt > Date.now()) {
    pairExpiresAt = value.newsPairing.expiresAt
    telegramLink.href = value.newsPairing.url
    telegramExpiry.textContent = `Expires ${
      new Date(pairExpiresAt).toISOString()
    }. Refresh native News settings after pairing.`
    telegramSetup.hidden = false
  }
}

window.setInterval(() => {
  if (pairExpiresAt && pairExpiresAt <= Date.now()) {
    telegramSetup.hidden = true
    telegramLink.removeAttribute("href")
    pairExpiresAt = 0
  }
}, 1000)

async function perform(operation: () => Promise<void>): Promise<void> {
  if (pending) return
  pending = true
  try {
    await operation()
  } catch (error) {
    status.textContent = error instanceof Error
      ? error.message
      : "The request failed"
  } finally {
    pending = false
  }
}

pairForm.addEventListener("submit", event => {
  event.preventDefault()
  const code = document.querySelector<HTMLInputElement>("#code")!
  void perform(async () => {
    if (!runtime) throw new Error("Native SDK startup has not completed")
    await runtime.pair(code.value)
    code.value = ""
  })
})
logout.addEventListener("click", () => {
  void perform(async () => {
    await runtime?.logout()
  })
})
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void runtime?.suspend()
  else runtime?.resume()
})
window.addEventListener("pagehide", () => {
  void runtime?.dispose()
})
window.addEventListener("pageshow", event => {
  if (event.persisted) location.reload()
})

async function start(): Promise<void> {
  try {
    const origin = apiOrigin(
      import.meta.env.VITE_API_BASE_URL,
      import.meta.env.DEV,
    )
    const api = new G2Api(origin, localStorage, () => {
      void runtime?.logout()
    })
    const bridge = await waitForEvenAppBridge()
    const logo = await apertureRaster(apertureSvg)
    runtime = new LensRuntime(api, bridge, logo, update)
    await runtime.start()
  } catch (error) {
    status.textContent = `Native startup unavailable: ${
      error instanceof Error ? error.message : "unknown SDK failure"
    }. No substitute bridge or lens preview is active.`
  }
}
void start()
