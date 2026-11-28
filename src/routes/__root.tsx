import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router"
import type { ReactNode } from "react"
import appIcon from "../../brand-kits/svg/app-icon.svg"
import appCss from "../styles.css?url"

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "SeeThrough — Clarity before every move.",
      },
      {
        name: "description",
        content:
          "SeeThrough for Even Realities G2. Glasses-first research, human-confirmed paper trading and optional cited Telegram news. Installation and backend setup.",
      },
      { name: "application-name", content: "SeeThrough" },
      { name: "apple-mobile-web-app-title", content: "SeeThrough" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: appIcon },
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),

  shellComponent: RootDocument,
})

/**
 * The root document component for the application.
 *
 * @param props - The properties for the RootDocument component.
 * @param props.children - The child elements to be rendered within the document.
 * @returns The rendered HTML document.
 */
function RootDocument({ children }: { children: ReactNode }) {
  // The informational website owns no account/session state and initializes
  // no analytics, replay, inspection overlay or telemetry error reporter.
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
