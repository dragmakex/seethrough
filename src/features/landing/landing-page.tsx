import logo from "../../../brand-kits/svg/logo-lockup-horizontal.svg"

export function LandingPage() {
  return (
    <div className="landing">
      <a className="landing-skip" href="#main">Skip to content</a>
      <header className="landing-header landing-width">
        <a href="#" aria-label="SeeThrough home">
          <img src={logo} alt="SeeThrough" width="210" height="48" />
        </a>
        <nav aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#install">Install</a>
        </nav>
      </header>
      <main id="main" className="landing-width">
        <section className="landing-hero" aria-labelledby="hero-title">
          <p className="landing-eyebrow">FOR EVEN REALITIES G2</p>
          <h1 id="hero-title">Clarity before every move.</h1>
          <p className="landing-intro">
            Market research, account insights and human-confirmed paper trading
            on your glasses. Optional cited news on Telegram.
          </p>
          <a className="landing-primary" href="#install">Install on G2</a>
        </section>
        <section id="features" className="landing-section" aria-labelledby="features-title">
          <h2 id="features-title">What SeeThrough provides</h2>
          <div className="landing-features">
            <article>
              <svg className="landing-feature-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M3 3v18h18M7 14l4-4 4 3 6-8" />
              </svg>
              <h3>Research & accounts</h3>
              <p>Voice research, quotes, charts, positions and price alerts. Sources and data freshness stay visible.</p>
            </article>
            <article>
              <svg className="landing-feature-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" />
                <path d="m8 12 3 3 5-6" />
              </svg>
              <h3>You approve every trade</h3>
              <p>IBKR paper and OKX demo. Every order or cancellation starts at NO and needs an explicit tap on G2.</p>
            </article>
            <article>
              <svg className="landing-feature-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M19 9h2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3h14v16a2 2 0 0 0 4 0M7 15h6M7 18h6" />
                <path d="M7 7h6v4H7z" />
              </svg>
              <h3>News, by choice</h3>
              <p>Personalized, cited news on glasses and Telegram. Separate opt-in; never trading commands.</p>
            </article>
          </div>
        </section>
        <section id="install" className="landing-section" aria-labelledby="install-title">
          <h2 id="install-title">Install on Even G2</h2>
          <p className="landing-description">You need G2 glasses, the Even App and Even Hub developer/tester access.</p>
          <ol className="landing-install">
            <li>
              <h3>Set up your backend</h3>
              <p>Follow the <a href="/BACKEND_SETUP.md">backend setup guide</a> to configure hosting, broker credentials, AI and transcription. Secrets stay on your server.</p>
            </li>
            <li>
              <h3>Install a Beta build</h3>
              <p>Build and pack the G2 app as <code>.ehpk</code> using the guide. Upload to Even Hub → Builds, promote to Beta and accept your Testing group invitation. In the Even App: Me → Beta tester → Install.</p>
            </li>
            <li>
              <h3>Pair and continue on glasses</h3>
              <p>Enter your server’s single-use pairing code in the app setup page. Use G2 for research and reviews; enable news separately if wanted.</p>
            </li>
          </ol>
          <p className="landing-description">
            For local testing, use <a href="https://hub.evenrealities.com/docs/test/local-testing">Even Hub’s QR launch</a>. It is not a permanent installation.
          </p>
          <p className="landing-note">Self-hosted · Paper/demo only · No public store release. Live broker and physical G2 verification remain pending.</p>
        </section>
      </main>
      <footer className="landing-footer landing-width">
        <p>SeeThrough · Clarity before every move.</p>
        <a href="/BACKEND_SETUP.md">Setup guide</a>
      </footer>
    </div>
  )
}
