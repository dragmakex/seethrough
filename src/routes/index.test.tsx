/** @effect-diagnostics asyncFunction:skip-file */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { LandingPage } from "../features/landing/landing-page"

describe("public index route", () => {
  it("provides installation navigation and backend and local-testing guides", () => {
    const markup = renderToStaticMarkup(<LandingPage />)
    for (const id of ["features", "voice", "install"]) {
      expect(markup).toContain(`id="${id}"`)
      expect(markup).toContain(`href="#${id}"`)
    }
    expect(markup).toContain("href=\"/BACKEND_SETUP.md\"")
    expect(markup).toContain(
      "href=\"https://hub.evenrealities.com/docs/test/local-testing\"",
    )
    expect(markup).toContain("href=\"/g2/\"")
  })

  it("does not mount operational controls or link to a browser dashboard", () => {
    const markup = renderToStaticMarkup(<LandingPage />)
    expect(markup).not.toMatch(/<(form|input|button|textarea|audio|canvas)\b/)
    expect(markup).not.toContain("href=\"/dashboard\"")
  })
})
