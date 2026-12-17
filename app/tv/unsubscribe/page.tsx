import type { Metadata } from "next";
import { headers } from "next/headers";
import { TV_UNSUBSCRIBE_API_PATH, validTvToken } from "@/lib/tv/subscribe";
import { isTvHost, tvHref } from "@/lib/tv/host";
import styles from "../tv.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Unsubscribe | Rob Booker TV",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Where the unsubscribe link in a TV email lands (open to everyone, also when the TV is for members
 * only). Opening it writes nothing (mail systems open links to check them): the person taps
 * Unsubscribe, a plain form post to /api/tv/subscribe/unsubscribe that comes back here with ?done=1.
 */
export default async function TvUnsubscribePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const token = typeof params.t === "string" && validTvToken(params.t) ? params.t : null;
  const view = params.done === "1" ? "done" : token && params.failed === "unavailable" ? "error" : token && !params.failed ? "ready" : "invalid";
  const home = tvHref(isTvHost((await headers()).get("host")));

  return (
    <div className={`${styles.tvPage} tv-page`}>
      <main className={styles.gate} data-tv-unsubscribe={view}>
        <div>
          <p className={styles.kicker}>Rob Booker TV</p>
          {view === "done" ? (
            <>
              <h1 className={styles.h1}>You’re unsubscribed</h1>
              <p>You won’t get any more emails from Rob Booker TV.</p>
              <a className={styles.b1} href={home}>
                Back to Rob Booker TV
              </a>
            </>
          ) : view === "ready" && token ? (
            <>
              <h1 className={styles.h1}>Unsubscribe?</h1>
              <p>Tap the button and you won’t get any more new-episode emails from Rob Booker TV.</p>
              <form method="post" action={TV_UNSUBSCRIBE_API_PATH}>
                <input type="hidden" name="t" value={token} />
                <input type="hidden" name="from" value="page" />
                <button type="submit" className={styles.b1} data-tv-unsubscribe-button>
                  Unsubscribe
                </button>
              </form>
            </>
          ) : view === "error" ? (
            <>
              <h1 className={styles.h1}>Something went wrong</h1>
              <p>We couldn’t unsubscribe you just now. Please try again in a minute.</p>
              {token ? (
                <form method="post" action={TV_UNSUBSCRIBE_API_PATH}>
                  <input type="hidden" name="t" value={token} />
                  <input type="hidden" name="from" value="page" />
                  <button type="submit" className={styles.b1}>
                    Try again
                  </button>
                </form>
              ) : null}
            </>
          ) : (
            <>
              <h1 className={styles.h1}>This link didn’t work</h1>
              <p>Use the unsubscribe link in the newest email from Rob Booker TV, or reply to that email and we’ll take you off the list.</p>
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
