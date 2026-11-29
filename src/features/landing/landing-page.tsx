import logo from "../../../brand-kits/svg/logo-lockup-horizontal.svg"

export function LandingPage() {
  return (
    <div className="landing">
      <a className="landing-skip" href="#main">
        Skip to content
      </a>
      <header className="landing-header landing-width">
        <a href="#" aria-label="SeeThrough home">
          <img src={logo} alt="SeeThrough" width="210" height="48" />
        </a>
        <nav aria-label="Main navigation">
          <a href="#features">
            Features
          </a>
          <a href="#voice">
            How to use
          </a>
          <a href="#install">
            Install
          </a>
        </nav>
      </header>
      <main id="main" className="landing-width">
        <section className="landing-hero" aria-labelledby="hero-title">
          <p className="landing-eyebrow">
            FOR EVEN REALITIES G2
          </p>
          <h1 id="hero-title">
            Clarity before every move.
          </h1>
          <p className="landing-intro">
            Tap Speak. Ask for market research, news or an order draft. Read the
            result on your glasses; you keep the final say.
          </p>
          <a className="landing-primary" href="#install">
            Install on G2
          </a>
        </section>
        <section
          id="features"
          className="landing-section"
          aria-labelledby="features-title"
        >
          <h2 id="features-title">
            What SeeThrough provides
          </h2>
          <div className="landing-features">
            <article>
              <svg
                className="landing-feature-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M3 3v18h18M7 14l4-4 4 3 6-8" />
              </svg>
              <h3>
                Research & accounts
              </h3>
              <p>
                Ask for quotes, charts, account context or cited news. The
                backend routes your request; no research menus to navigate.
              </p>
            </article>
            <article>
              <svg
                className="landing-feature-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" />
                <path d="m8 12 3 3 5-6" />
              </svg>
              <h3>
                You approve every trade
              </h3>
              <p>
                Connect your own OKX demo account. Every order or cancellation
                starts at NO and needs a deliberate tap.
              </p>
            </article>
            <article>
              <svg
                className="landing-feature-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M19 9h2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3h14v16a2 2 0 0 0 4 0M7 15h6M7 18h6" />
                <path d="M7 7h6v4H7z" />
              </svg>
              <h3>
                News, by choice
              </h3>
              <p>
                Ask to link Telegram and subscribe to your interests. Research
                personalization is a separate opt-in, never hidden analytics.
              </p>
            </article>
          </div>
        </section>
        <section
          id="voice"
          className="landing-section"
          aria-labelledby="voice-title"
        >
          <h2 id="voice-title">
            Two choices. Then just speak.
          </h2>
          <p className="landing-description">
            The glasses home has only Speak and Speak (phone mic). Tap to start
            and stop, or hold and release. Read your result, then choose Back to
            ask again.
          </p>
          <dl className="landing-examples">
            <div>
              <dt>
                “Show a one-month BTC-USDT chart on OKX.”
              </dt>
              <dd>
                A native chart from available broker history, with source and
                freshness.
              </dd>
            </div>
            <div>
              <dt>
                “Draft a limit buy of BTC-USDT on OKX.”
              </dt>
              <dd>
                Clarify missing terms, then read the default-NO review. Only a
                deliberate confirmation tap submits; saying “yes” does not
                execute.
              </dd>
            </div>
            <div>
              <dt>
                “Subscribe me to Bitcoin news on Telegram.”
              </dt>
              <dd>
                Open the link in phone setup and press Start once. Then
                explicitly subscribe by voice. Pairing alone never enables
                delivery.
              </dd>
            </div>
            <div>
              <dt>
                “Personalize my news using my research.”
              </dt>
              <dd>
                Separately opt in to future research-derived interests. No raw
                audio, private-chat ingestion or account amounts. Ask to mute,
                unsubscribe or reset anytime.
              </dd>
            </div>
          </dl>
          <p className="landing-description">
            Ambiguous venue or instrument? The assistant asks instead of
            guessing. Missing data stays unavailable.
          </p>
        </section>
        <section
          id="install"
          className="landing-section"
          aria-labelledby="install-title"
        >
          <h2 id="install-title">
            Install on Even G2
          </h2>
          <p className="landing-description">
            Use Even G2 with the Even App, or the official desktop simulator
            without glasses.
          </p>
          <ol className="landing-install">
            <li>
              <h3>
                Use a configured deployment
              </h3>
              <p>
                The operator follows the{" "}
                <a href="/BACKEND_SETUP.md">
                  setup guide
                </a>{" "}
                for HTTPS, credential encryption, AI and transcription. Users
                connect their own OKX demo accounts; they do not need to host
                those services.
              </p>
            </li>
            <li>
              <h3>
                Install a Beta build
              </h3>
              <p>
                Build and pack the G2 app as{" "}
                <code>
                  .ehpk
                </code>{" "}
                using the guide. Upload to Even Hub → Builds, promote to Beta
                and accept your Testing group invitation. In the Even App: Me →
                Beta tester → Install.
              </p>
            </li>
            <li>
              <h3>
                Pair and continue on glasses
              </h3>
              <p>
                <a href="/g2/">
                  Open account setup
                </a>{" "}
                and connect your own OKX demo API key, secret and passphrase to
                this hosted backend. Credentials are validated and encrypted on
                the server, not stored in browser fields. Then open the app in
                Even App or the simulator and Speak. The operator pairing code
                is separate and is not for public users.
              </p>
            </li>
          </ol>
          <p className="landing-description">
            For hardware development, use{" "}
            <a href="https://hub.evenrealities.com/docs/test/local-testing">
              Even Hub’s QR launch
            </a>. For laptop testing, run the{" "}
            <a href="https://www.npmjs.com/package/@evenrealities/evenhub-simulator">
              official simulator
            </a>{" "}
            against your hosted{" "}
            <code>
              /g2/
            </code>{" "}
            app. Neither proves physical-device behavior.
          </p>
          <p className="landing-note">
            Self-hosted · Paper/demo only · No public store release. Live broker
            and physical G2 verification remain pending.
          </p>
        </section>
      </main>
      <footer className="landing-footer landing-width">
        <p>
          SeeThrough · Clarity before every move.
        </p>
        <a href="/BACKEND_SETUP.md">
          Setup guide
        </a>
      </footer>
    </div>
  )
}
