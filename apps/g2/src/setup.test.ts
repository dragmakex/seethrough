import { expect, test } from "bun:test"
import { PlatformError } from "../../../packages/contracts/src/errors"
import { connectOwnOkx } from "./setup"

const inputs = () => ({
  apiKey: { value: "personal-demo-key" },
  apiSecret: { value: "personal-demo-secret" },
  passphrase: { value: "personal-passphrase" },
})

test("phone setup submits the user's credentials and clears all inputs after success", async () => {
  const fields = inputs()
  let submitted: unknown
  await connectOwnOkx(fields, async credentials => {
    submitted = credentials
  })
  expect(submitted).toEqual({
    apiKey: "personal-demo-key",
    apiSecret: "personal-demo-secret",
    passphrase: "personal-passphrase",
  })
  expect(Object.values(fields).map(field => field.value)).toEqual(["", "", ""])
})

test("failed phone setup clears every credential and shows no remote secret-bearing error", async () => {
  const fields = inputs()
  await expect(connectOwnOkx(fields, async credentials => {
    throw new Error(JSON.stringify(credentials))
  }))
    .rejects
    .toThrow(
      "Could not connect your OKX demo account. Check your credentials and try again.",
    )
  expect(Object.values(fields).map(field => field.value)).toEqual(["", "", ""])
  const second = inputs()
  try {
    await connectOwnOkx(second, async () => {
      throw new Error("personal-demo-secret")
    })
  } catch (error) {
    expect(String(error)).not.toContain("personal-demo-secret")
  }
})

test("setup distinguishes actionable server failures without displaying remote text", async () => {
  for (const [code, expected] of [
    ["SETUP", "unavailable on this server"],
    ["RATE_LIMIT", "Wait ten minutes"],
    ["ACCOUNT_LIMIT", "capacity has been reached"],
    ["PERMISSION", "official HTTPS setup link"],
    ["TRANSPORT", "Check your connection"],
    ["CONNECTION_FAILED", "Check your credentials"],
  ]) {
    const fields = inputs()
    await expect(connectOwnOkx(fields, async () => {
      throw new PlatformError({ code: code!, message: "private-demo-secret" })
    })).rejects.toThrow(expected!)
    expect(Object.values(fields).map(field => field.value)).toEqual(["", "", ""])
  }
})
