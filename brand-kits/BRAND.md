# SeeThrough — Aperture Brand Guidelines

**Tagline:** _Clarity before every move._
**Design Direction:** Apple Human Interface Guidelines (Clarity · Deference · Depth)
**Full Presentation Deck:** [`see-through-aperture-brand-kit.pdf`](./see-through-aperture-brand-kit.pdf)

---

## 1. Logo System

The **Aperture** mark fuses a clean horizontal optical eye outline with a circular iris housing three ascending rounded trading candlesticks (left shorter, center tallest, right medium).

| Asset                | File                                                                 | Use Case                                      |
| -------------------- | -------------------------------------------------------------------- | --------------------------------------------- |
| Primary Mark (Blue)  | [`svg/logo-mark.svg`](./svg/logo-mark.svg)                           | Light surfaces, headers, splash screens       |
| Inverse Mark (White) | [`svg/logo-mark-white.svg`](./svg/logo-mark-white.svg)               | `#007AFF` blue surfaces, dark mode, app icons |
| Monochrome Ink       | [`svg/logo-mark-ink.svg`](./svg/logo-mark-ink.svg)                   | Print, monochrome receipts, engraving         |
| Horizontal Lockup    | [`svg/logo-lockup-horizontal.svg`](./svg/logo-lockup-horizontal.svg) | Web navigation bars, documents                |
| Stacked Lockup       | [`svg/logo-lockup-stacked.svg`](./svg/logo-lockup-stacked.svg)       | Covers, onboarding, hardware packaging        |
| Apple App Icon       | [`svg/app-icon.svg`](./svg/app-icon.svg)                             | iOS / macOS / web app squircle icon           |
| Full-bleed App Icon | [`svg/logo-app-bleed.svg`](./svg/logo-app-bleed.svg) | Third-party surfaces that apply their own corner mask |
| Upload PNG (1024px) | [`png/seethrough-logo.png`](./png/seethrough-logo.png) | Raster export of the full-bleed icon for submissions |

- **Clearspace:** Maintain at least `0.5×` the iris diameter on all sides.
- **Minimum size:** `24px` width for full mark with wicks; `16px` favicon inside squircle.
- **Never:** distort proportions, add drop-shadow neon glows, rotate the eye, or substitute different candlestick counts.

The full-bleed icon preserves the app icon’s mark, geometry and gradient, without pre-rounded corners. Use it for upload platforms such as DoraHacks that apply their own mask; it does not replace the squircle app icon. Keep the PNG export aligned with its SVG source.

## 2. Color System

| Token            | Hex       | Role                                                           |
| ---------------- | --------- | -------------------------------------------------------------- |
| System Blue      | `#007AFF` | Primary brand mark, primary CTA (`Confirm`), active indicators |
| Deep Cobalt      | `#0051D5` | Pressed states, high-contrast links, depth accents             |
| Ice Mist         | `#EBF4FF` | Tinted chips, selected rows, blueprint surfaces                |
| Slate Ink        | `#1D1D1F` | Primary headlines, wordmark, quotes                            |
| Pure White       | `#FFFFFF` | Elevated cards, modals, primary light surfaces                 |
| Alabaster Canvas | `#EEF2F6` | Application outer canvas                                       |
| Muted Gray       | `#86868B` | Secondary captions, timestamps, venue metadata                 |
| Gain Green       | `#34C759` | Positive price deltas (`+1.4%`) and verified fills             |
| Alert Red        | `#FF3B30` | Losses, cancellations, risk warnings                           |
| Caution Amber    | `#FF9500` | Delayed/stale quotes, pending verification                     |

All tokens are exported in [`tokens.css`](./tokens.css) with matching Apple Dark Mode equivalents.

## 3. Typography

- **Display & UI:** `SF Pro Display` / `SF Pro Text` (`-apple-system, BlinkMacSystemFont, sans-serif`)
- **Technical & Metadata:** `SF Mono` (`ui-monospace, Menlo, monospace`) for venue tags (`IBKR PAPER`, `OKX DEMO`), order IDs, and hex values.
- **Financial Numerals:** Always enforce `font-variant-numeric: tabular-nums` on prices, PnL, strikes, quantities, and timestamps so live updates never jitter horizontally.

## 4. Product & Hardware Adaptation

- **Human-Confirmed Safety:** Review tickets default to **NO** selected first; explicit tap on `#007AFF` **Confirm** authorizes writes.
- **Even Realities G2 Lenses (`576×288`, 16-level monochrome green):** Strip card chrome and shadows; preserve the exact Aperture mark silhouette in crisp 1-bit/4-bit bright green, keep screen content under ~240 characters, and use high-contrast spacing over boxes.
- **Telegram Asset News:** Calm informational lock-screen alerts only — cited source, asset symbol, and concise summary; never trade buttons or account amounts.
