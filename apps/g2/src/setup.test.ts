import { expect, test } from "bun:test"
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
