import type { Metadata } from "next";
import { headers } from "next/headers";
import { isTvHost, tvHref } from "@/lib/tv/host";
import { tvConfirmAddressScript } from "@/lib/tv/confirmAddress";
import { TV_CONFIRM_API_PATH, validTvToken } from "@/lib/tv/subscribe";
import styles from "../tv.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm your email | Rob Booker TV",
  robots: { index: false, follow: false },
  // Not no-referrer: with that, browsers post the Confirm form with "Origin: null". strict-origin
  // still sends no path (so never the token), only https://tv.robbooker.com.
  referrer: "strict-origin",
};

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Where the confirm link in the sign-up email lands (open to everyone, also when the TV is for
 * members only). Opening it writes nothing (mail systems open links to check them): the person taps
 * Confirm, a plain form post to /api/tv/subscribe/confirm, which goes on to the TV home's note.
 * The script at the top takes the token out of the page address before the site's Google tag can
 * report it (lib/tv/confirmAddress.ts).
 */
export default async function TvConfirmPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const token = typeof params.t === "string" && validTvToken(params.t) ? params.t : null;
  const home = tvHref(isTvHost((await headers()).get("host")));

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <script dangerouslySetInnerHTML={{ __html: tvConfirmAddressScript(token ? "ready" : "invalid") }} />
      <main className={styles.gate} data-tv-confirm={token ? "ready" : "invalid"}>
        <div>
          <p className={styles.kicker}>Rob Booker TV</p>
          {token ? (
            <>
              <h1 className={styles.h1}>One more tap</h1>
              <p>Confirm your email and we’ll let you know each time a new episode comes out.</p>
              <form method="post" action={TV_CONFIRM_API_PATH}>
                <input type="hidden" name="t" value={token} />
                <button type="submit" className={styles.b1} data-tv-confirm-button>
                  Confirm
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className={styles.h1}>This link didn’t work</h1>
              <p>Enter your email on Rob Booker TV again and we’ll send a new one.</p>
              <a className={styles.b2} href={home}>
                Back to Rob Booker TV
              </a>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
