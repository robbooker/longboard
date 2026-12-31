import {
  SECOND_PAYCHECK_WEBINAR,
  WEBINAR_RISK_DISCLOSURE,
  hasBriefingClosed,
  briefingLabel,
  hasOfferEnded,
  isBriefingOnDemand,
  onDemandWhenLabel,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import ScrollToRegisterButton from "./ScrollToRegisterButton";
import WebinarEnded from "./WebinarEnded";
import WebinarRegistrationForm from "./WebinarRegistrationForm";
import WebinarStickyBars from "./WebinarStickyBars";
import styles from "./WebinarLanding.module.css";

/** Set to a local public path (e.g. "/images/rob-booker.jpg") once the host photo is ready. */
/** Button words once the briefing is on demand (no "seat", no "Friday"). */
export const ON_DEMAND_CTA = "Get instant access \u2192";

export const HOST_HEADSHOT_PATH: string | null = "/webinar/rob-booker.jpg";

export default function WebinarLanding({
  config = SECOND_PAYCHECK_WEBINAR,
  fontClass = "",
  now,
}: {
  config?: WebinarConfig;
  fontClass?: string;
  /** The time to judge "has the briefing closed?" by (tests pass one; the page uses the clock). */
  now?: Date;
}) {
  if (hasBriefingClosed(now ?? new Date(), config)) {
    return <WebinarEnded config={config} fontClass={fontClass} />;
  }
  // After the premiere starts, the page says "Watch now" instead of the premiere date (Liz, 12-16).
  const onDemand = isBriefingOnDemand(config, now ?? new Date());
  const whenNote = onDemand ? onDemandWhenLabel(config) : `${config.dateLabel}${config.timeLabel ? ` · ${config.timeLabel}` : ""}`;

  return (
    <div className={`${styles.page} ${fontClass}`.trim()}>
      <WebinarStickyBars config={config} onDemand={onDemand} />
      <main className={styles.main}>
        {/* Section 1: Above the fold / Hero */}
        <section className={styles.heroSection} aria-labelledby="webinar-hero-heading">
          <div className={styles.heroGrid}>
            <div className={styles.heroCopy}>
              {HOST_HEADSHOT_PATH && (
                <p className={styles.heroHost}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={HOST_HEADSHOT_PATH} alt="" className={styles.heroHostPhoto} width={148} height={148} />
                  <span className={styles.heroHostText}>
                    <span>Hosted by</span> <b>Rob Booker</b>
                  </span>
                </p>
              )}
              <p className={styles.eyebrow}>
                <span className={styles.eyebrowDot} aria-hidden="true" />
                {onDemand
                  ? `${briefingLabel(now ?? new Date(), config)} • ${onDemandWhenLabel(config).replace(" · ", " • ")}`.toUpperCase()
                  : `LIMITED-TIME BRIEFING • PREMIERES ${config.dateLabel.toUpperCase()}`}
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
                Wall Street’s algorithms have turned the S&amp;P 500 into a meat grinder.{" "}
                {onDemand ? "In this briefing" : "On Friday"}, I’m going to show you the one corner of the stock market that’s still too
                small, too messy, and too human for the robots to ruin—and how we trade it in under
                two hours a day.
              </p>
            </div>

            <WebinarRegistrationForm config={config} onDemand={onDemand} limitedTime={!hasOfferEnded(now ?? new Date(), config)} />
          </div>
        </section>

        {/* The numbers, each taken from the copy on this page */}
        <section className={styles.statStrip} aria-label="By the numbers">
          <ul className={styles.statList}>
            <li className={styles.stat}>
              <b>60%</b>
              <span>of U.S. workers expect AI to eliminate more jobs than it creates</span>
            </li>
            <li className={styles.stat}>
              <b>$2–$10</b>
              <span>stocks: the corner of the market the big funds leave alone</span>
            </li>
            <li className={styles.stat}>
              <b>15 min</b>
              <span>to build a clean morning watchlist</span>
            </li>
            <li className={styles.stat}>
              <b>2 hrs</b>
              <span>a day, then back to your actual life</span>
            </li>
          </ul>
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
            <ol className={styles.squeezeList}>
              <li className={styles.squeezeCard}>
                <strong>Your career:</strong> Companies are actively looking for ways to replace
                white-collar headcount with software.
              </li>
              <li className={styles.squeezeCard}>
                <strong>Your portfolio:</strong> If you’re passively invested in index funds, nearly
                half your money is accidentally tied up in the exact same handful of mega-cap AI
                stocks.
              </li>
            </ol>
            <p className={styles.bodyParagraph}>
              You don’t need another side hustle that takes 30 hours a week, and you definitely
              don’t need to step into a fistfight with Citadel’s trading bots in Nvidia or Apple.
            </p>
            <p className={styles.callout}>
              You need a repeatable, rules-based skill in the <strong>only</strong> arena where a
              small retail account actually has a structural speed advantage over Wall Street:{" "}
              <strong>micro-cap and small-cap stocks.</strong>
            </p>
          </div>
        </section>

        {/* Section 3: What We're Covering Live on Friday */}
        <section className={`${styles.section} ${styles.sectionTint}`} aria-labelledby="webinar-breakdown-heading">
          <div className={styles.sectionWide}>
            <p className={styles.kicker}>In this briefing</p>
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
            <div className={styles.midCta}>
              <ScrollToRegisterButton {...(onDemand ? { label: ON_DEMAND_CTA } : {})} />
              <p className={styles.midCtaNote}>Free · {whenNote}</p>
            </div>
          </div>
        </section>

        {/* Section 4: The Anti-Guru Filter */}
        <section className={styles.section} aria-labelledby="webinar-filter-heading">
          <p className={styles.kicker}>The anti-guru filter</p>
          <h2 id="webinar-filter-heading" className={styles.sectionHeading}>
            Who This Is For (And Who Should Skip It)
          </h2>
          <div className={styles.filterGrid}>
            <div className={`${styles.filterCard} ${styles.filterYes}`}>
              <h3 className={styles.filterCardTitle}>{onDemand ? "Watch this if:" : "Show up on Friday if:"}</h3>
              <ul className={`${styles.filterList} ${styles.checkList}`}>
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

            <div className={`${styles.filterCard} ${styles.filterNo}`}>
              <h3 className={styles.filterCardTitle}>Skip this if:</h3>
              <ul className={`${styles.filterList} ${styles.crossList}`}>
                <li>You’re looking for a &quot;get rich by Friday&quot; lottery ticket.</li>
                <li>You refuse to take small losses or follow basic risk management.</li>
                <li>You want someone to yell at you in a Discord chat room with rocket emojis.</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Section 5: About the Host */}
        <section className={`${styles.section} ${styles.sectionTint}`} aria-labelledby="webinar-host-heading">
          <p className={styles.kicker}>Your host</p>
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
              <p className={styles.hostBadge}>
                <b>25</b> years trading the markets
              </p>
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
              {onDemand ? "Watch it now" : `Join me this ${config.dateLabel}`}, and see how the Second Paycheck Protocol works
              from the inside.
            </p>
            <ScrollToRegisterButton variant="onDark" {...(onDemand ? { label: ON_DEMAND_CTA } : {})} />
            <p className={styles.finalNote}>
              Free · {whenNote}
            </p>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <p className={styles.disclosure}>
          <em>{WEBINAR_RISK_DISCLOSURE}</em>
        </p>
      </footer>
    </div>
  );
}
