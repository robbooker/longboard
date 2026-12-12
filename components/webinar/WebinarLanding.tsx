import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";
import ScrollToRegisterButton from "./ScrollToRegisterButton";
import WebinarRegistrationForm from "./WebinarRegistrationForm";
import styles from "./WebinarLanding.module.css";

/** Set to a local public path (e.g. "/images/rob-booker.jpg") once the host photo is ready. */
export const HOST_HEADSHOT_PATH: string | null = null;

export default function WebinarLanding({
  config = SECOND_PAYCHECK_WEBINAR,
  fontClass = "",
}: {
  config?: WebinarConfig;
  fontClass?: string;
}) {
  return (
    <div className={`${styles.page} ${fontClass}`.trim()}>
      <main className={styles.main}>
        {/* Section 1: Above the fold / Hero */}
        <section className={styles.heroSection} aria-labelledby="webinar-hero-heading">
          <div className={styles.heroGrid}>
            <div className={styles.heroCopy}>
              <p className={styles.eyebrow}>
                LIMITED-TIME BRIEFING • PREMIERES {config.dateLabel.toUpperCase()}
              </p>
              <h1 id="webinar-hero-heading" className={styles.heroTitle}>
                {config.title}
              </h1>
              <p className={styles.heroSubhead}>
                How Everyday Traders Are Using Small-Cap Momentum to Build an Income Stream No HR
                Department—or AI—Can Automate Away.
              </p>
              <p className={styles.heroLead}>
                60% of U.S. workers expect AI to eliminate more jobs than it creates. Meanwhile,
                Wall Street’s algorithms have turned the S&amp;P 500 into a meat grinder. On
                Wednesday, I’m going to show you the one corner of the stock market that’s still too
                small, too messy, and too human for the robots to ruin—and how we trade it in under
                two hours a day.
              </p>
            </div>

            <WebinarRegistrationForm config={config} />
          </div>
        </section>

        {/* Section 2: The Reality Check */}
        <section className={styles.section} aria-labelledby="webinar-reality-heading">
          <div className={styles.sectionNarrow}>
            <h2 id="webinar-reality-heading" className={styles.sectionHeading}>
              AI Can’t Fire You From Your Own Brokerage Account.
            </h2>
            <p className={styles.bodyParagraph}>
              If you’ve been paying attention to the news lately, you’re getting squeezed from both
              sides:
            </p>
            <ol className={styles.orderedList}>
              <li>
                <strong>Your career:</strong> Companies are actively looking for ways to replace
                white-collar headcount with software.
              </li>
              <li>
                <strong>Your portfolio:</strong> If you’re passively invested in index funds, nearly
                half your money is accidentally tied up in the exact same handful of mega-cap AI
                stocks.
              </li>
            </ol>
            <p className={styles.bodyParagraph}>
              You don’t need another side hustle that takes 30 hours a week, and you definitely
              don’t need to step into a fistfight with Citadel’s trading bots in Nvidia or Apple.
            </p>
            <p className={styles.bodyParagraph}>
              You need a repeatable, rules-based skill in the <strong>only</strong> arena where a
              small retail account actually has a structural speed advantage over Wall Street:{" "}
              <strong>micro-cap and small-cap stocks.</strong>
            </p>
          </div>
        </section>

        {/* Section 3: What We're Covering Live on Wednesday */}
        <section className={styles.section} aria-labelledby="webinar-breakdown-heading">
          <div className={styles.sectionNarrow}>
            <h2 id="webinar-breakdown-heading" className={styles.sectionHeading}>
              Here Is the Exact Breakdown You’ll Get:
            </h2>
            <ul className={styles.breakdownList}>
              <li className={styles.breakdownItem}>
                <strong>The Institutional Blind Spot:</strong> Why billion-dollar hedge funds are
                legally and structurally locked out of $2 to $10 stocks—and why their neglect is
                your only real edge.
              </li>
              <li className={styles.breakdownItem}>
                <strong>How to Stop Being Exit Liquidity:</strong> Most micro-cap companies aren’t
                curing diseases; they’re selling shares to retail traders. I’ll show you how to spot
                dilution traps before the rug-pull happens.
              </li>
              <li className={styles.breakdownItem}>
                <strong>Make AI Your Research Intern:</strong> We don’t fight AI—we use it to do the
                boring morning prep. See how to scan filings, filter pre-market gappers, and build a
                clean watchlist in 15 minutes flat.
              </li>
              <li className={styles.breakdownItem}>
                <strong>The Noon-Shutoff Method:</strong> Why the best small-cap action happens in
                the first two hours of the day—so you can take your setups, manage your risk, and
                get back to your actual life.
              </li>
              <li className={styles.breakdownItem}>
                <strong>Inside the Booker Stock Club:</strong> At the end of the briefing, I’ll pull
                back the curtain on the brand-new <strong>Booker Stock Club</strong>—the tools,
                daily prep, and live community we built for traders who want to do this together
                every morning.
              </li>
            </ul>
          </div>
        </section>

        {/* Section 4: The Anti-Guru Filter */}
        <section className={styles.section} aria-labelledby="webinar-filter-heading">
          <h2 id="webinar-filter-heading" className={styles.sectionHeading}>
            Who This Is For (And Who Should Skip It)
          </h2>
          <div className={styles.filterGrid}>
            <div className={styles.filterCard}>
              <h3 className={styles.filterCardTitle}>Show up on Wednesday if:</h3>
              <ul className={styles.filterList}>
                <li>
                  You want a realistic, rules-based framework for trading volatile small-cap stocks
                  without staring at six monitors all day.
                </li>
                <li>
                  You’re tired of hype-man alert services that text you a ticker <em>after</em> it’s
                  already up 40%.
                </li>
                <li>
                  You want to build a genuine, self-reliant trading skill as career and inflation
                  insurance.
                </li>
              </ul>
            </div>

            <div className={styles.filterCard}>
              <h3 className={styles.filterCardTitle}>Skip this if:</h3>
              <ul className={styles.filterList}>
                <li>You’re looking for a &quot;get rich by Friday&quot; lottery ticket.</li>
                <li>You refuse to take small losses or follow basic risk management.</li>
                <li>You want someone to yell at you in a Discord chat room with rocket emojis.</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Section 5: About the Host */}
        <section className={styles.section} aria-labelledby="webinar-host-heading">
          <h2 id="webinar-host-heading" className={styles.sectionHeading}>
            Hosted by Rob Booker
          </h2>
          <div className={styles.hostLayout}>
            <div className={styles.headshotFrame} aria-hidden={HOST_HEADSHOT_PATH ? undefined : true}>
              {HOST_HEADSHOT_PATH ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={HOST_HEADSHOT_PATH} alt="Rob Booker" className={styles.headshotImage} />
              ) : (
                <span className={styles.headshotInitials}>RB</span>
              )}
            </div>
            <div className={styles.hostBio}>
              <p className={styles.bodyParagraph}>
                I’ve been trading the markets for 25 years. I’ve seen every indicator, every
                &quot;foolproof&quot; bot, and every market cycle—and I’ve blown up enough trades in
                my early days to know that survival and risk management are the only things that
                actually matter.
              </p>
              <p className={styles.bodyParagraph}>
                I built the <strong>Booker Stock Club</strong> for traders who are smart, slightly
                skeptical, and tired of the noise. No fluff, no fake lifestyle flexing—just clean
                small-cap research, disciplined execution, and a room full of people taking the
                craft seriously.
              </p>
            </div>
          </div>
        </section>

        {/* Section 6: Final Call to Action */}
        <section className={styles.finalCta} aria-labelledby="webinar-cta-heading">
          <div className={styles.finalCtaInner}>
            <h2 id="webinar-cta-heading" className={styles.sectionHeading}>
              Don’t Wait for Your Industry to &quot;Restructure.&quot;
            </h2>
            <p className={styles.bodyParagraph}>
              Join me this {config.dateLabel}, and see how the Second Paycheck Protocol works
              from the inside.
            </p>
            <ScrollToRegisterButton />
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <p className={styles.disclosure}>
          <em>
            Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial
            risk of loss and is not suitable for every investor. Nothing presented in this
            briefing is personalized financial advice or a guarantee of future results. We’re here
            to teach process, risk management, and market mechanics—not magic.
          </em>
        </p>
      </footer>
    </div>
  );
}
