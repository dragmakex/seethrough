import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk"
import * as Effect from "effect/Effect"
import apertureSvg from "../../../brand-kits/svg/logo-mark-white.svg?raw"
import { apiOrigin, G2Api } from "./api"
import { apertureRaster } from "./raster"
import { type CompanionStatus, LensRuntime } from "./runtime"
import { connectOwnOkx } from "./setup"
import "./styles.css"

const status = document.querySelector<HTMLParagraphElement>("#status")!
const connection = document.querySelector<HTMLParagraphElement>("#connection")!
const pairForm = document.querySelector<HTMLFormElement>("#pair-form")!
const okxForm = document.querySelector<HTMLFormElement>("#okx-form")!
const apiKey = document.querySelector<HTMLInputElement>("#api-key")!
const apiSecret = document.querySelector<HTMLInputElement>("#api-secret")!
const passphrase = document.querySelector<HTMLInputElement>("#passphrase")!
const logout = document.querySelector<HTMLButtonElement>("#logout")!
const telegramSetup = document.querySelector<HTMLElement>("#telegram-setup")!
const telegramLink = document.querySelector<HTMLAnchorElement>(
  "#telegram-link",
)!
const telegramExpiry = document.querySelector<HTMLParagraphElement>(
  "#telegram-expiry",
)!
let runtime: LensRuntime | null = null
let api: G2Api | null = null
let pending = false
let pairExpiresAt = 0

function update(value: CompanionStatus): void {
  status.textContent = value.message
  connection.textContent = `${value.paired ? "Paired" : "Not paired"} · ${
    value.connected ? "authenticated connection" : "offline"
  } · ${
    value.nativeReady
      ? "SDK startup accepted; hardware delivery not proven"
      : "native startup pending"
  }`
  logout.disabled = !value.paired
  pairForm.hidden = value.paired
  okxForm.hidden = value.paired
  if (!value.paired) {
    telegramSetup.hidden = true
    telegramLink.removeAttribute("href")
    pairExpiresAt = 0
  } else if (value.newsPairing && value.newsPairing.expiresAt > Date.now()) {
    pairExpiresAt = value.newsPairing.expiresAt
    telegramLink.href = value.newsPairing.url
    telegramExpiry.textContent = `Expires ${
      new Date(pairExpiresAt).toISOString()
    }. Open Telegram and tap Start yourself, then return to G2. Linking alone does not enable news.`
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

okxForm.addEventListener("submit", event => {
  event.preventDefault()
  if (pending) {
    okxForm.reset()
    return
  }
  void perform(async () => {
    await connectOwnOkx(
      { apiKey, apiSecret, passphrase },
      async credentials => {
        if (!api) throw new Error("Account setup is unavailable")
        await Effect.runPromise(api.connectOkx(credentials))
        if (runtime) await runtime.adoptSession()
        else browserSession()
      },
    )
  })
})
pairForm.addEventListener("submit", event => {
  event.preventDefault()
  const code = document.querySelector<HTMLInputElement>("#code")!
  void perform(async () => {
    if (!api) throw new Error("Account setup is unavailable")
    if (!/^\d{6}$/.test(code.value)) {
      throw new Error("Enter the six-digit owner pairing code")
    }
    await Effect.runPromise(api.pair(code.value))
    if (runtime) await runtime.adoptSession()
    else browserSession()
    code.value = ""
  })
})
logout.addEventListener("click", () => {
  void perform(async () => {
    if (runtime) await runtime.logout()
    else {
      try {
        if (api) await Effect.runPromise(api.revokeSession())
      } finally {
        browserSession()
      }
    }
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

function browserSession(): void {
  const paired = !!api?.sessionToken
  okxForm.hidden = paired
  pairForm.hidden = paired
  logout.disabled = !paired
  if (!paired) {
    telegramSetup.hidden = true
    telegramLink.removeAttribute("href")
    pairExpiresAt = 0
  }
  status.textContent = paired
    ? "Account connected. Open this setup in the Even App or simulator for voice on G2."
    : "Connect your own OKX demo account here. Its region must match this backend. Voice on G2 requires the Even App or simulator."
  connection.textContent = paired
    ? "Account connected · native voice not active"
    : "Not connected"
}

async function start(): Promise<void> {
  try {
    const origin = apiOrigin(
      import.meta.env.VITE_API_BASE_URL,
      import.meta.env.DEV,
    )
    api = new G2Api(origin, localStorage, () => {
      if (runtime) void runtime.logout()
      else browserSession()
    })
    browserSession()
    const bridge = await waitForEvenAppBridge()
    const logo = await apertureRaster(apertureSvg)
    runtime = new LensRuntime(api, bridge, logo, update)
    await runtime.start()
  } catch {
    if (api) browserSession()
    else {status.textContent =
        "Account setup is unavailable. Check the public backend configuration."}
  }
}
void start()
