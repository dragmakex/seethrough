import { PlatformError } from "../../../packages/contracts/src/errors"
import type { OkxConnectionRequest } from "../../../packages/contracts/src/platform"

type CredentialInputs = {
  readonly [Key in keyof OkxConnectionRequest]: { value: string }
}

/** Phone-only boundary: input values are cleared on every settled connection attempt. */
export async function connectOwnOkx(
  inputs: CredentialInputs,
  connect: (credentials: OkxConnectionRequest) => Promise<void>,
): Promise<void> {
  try {
    await connect({
      apiKey: inputs.apiKey.value,
      apiSecret: inputs.apiSecret.value,
      passphrase: inputs.passphrase.value,
    })
  } catch (error) {
    let message = "Could not connect your OKX demo account. Check your credentials and try again."
    if (error instanceof PlatformError) {
      switch (error.code) {
        case "SETUP":
          message = "Personal account setup is unavailable on this server. Contact the operator."
          break
        case "RATE_LIMIT":
          message = "Too many setup attempts. Wait ten minutes before trying again."
          break
        case "ACCOUNT_LIMIT":
          message = "Personal account capacity has been reached. Contact the operator."
          break
        case "PERMISSION":
          message = "Setup is not allowed from this page. Open the official HTTPS setup link."
          break
        case "TRANSPORT":
          message = "Could not reach account setup. Check your connection before trying again."
          break
      }
    }
    throw new Error(message)
  } finally {
    inputs.apiKey.value = ""
    inputs.apiSecret.value = ""
    inputs.passphrase.value = ""
  }
}
