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
  } catch {
    throw new Error(
      "Could not connect your OKX demo account. Check your credentials and try again.",
    )
  } finally {
    inputs.apiKey.value = ""
    inputs.apiSecret.value = ""
    inputs.passphrase.value = ""
  }
}
