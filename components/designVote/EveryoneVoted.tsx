"use client";

import { useEffect, useState } from "react";
import type { CommunityResults } from "@/lib/designVote/community";
import type { FinaleScreen } from "@/lib/designVote/types";
import styles from "./designVote.module.css";

// "How everyone voted": the reward for finishing. The server hands it only to a voter who has
// finished every screen, and it is totals only. (The import above is a type: nothing is bundled.)
//
// Its height is not known until the totals are in (a line, or thirty bars), so the finished page
// draws what comes under it only once this says it has settled (onSettled): the forms and buttons
// below are first drawn where they stay, and nothing a person is about to press moves. An answer
// that takes longer than WAIT_MS counts as no answer, so the page under it is never held back long.

type View = { kind: "loading" } | { kind: "none" } | { kind: "ready"; results: CommunityResults };
const percent = (share: number) => `${Math.round(share * 100)}%`;
const WAIT_MS = 8000;

export default function EveryoneVoted({ finale, onSettled }: { finale: FinaleScreen[]; onSettled: () => void }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    const stop = new AbortController();
    const late = window.setTimeout(() => stop.abort(), WAIT_MS);
    fetch("/api/design-vote/everyone", { cache: "no-store", credentials: "same-origin", signal: stop.signal })
      .then(async (response) => (response.ok ? { kind: "ready" as const, results: (await response.json()) as CommunityResults } : { kind: "none" as const }))
      .catch(() => ({ kind: "none" as const }))
      .then((next) => {
        window.clearTimeout(late);
        if (!live) return;
        // One drawing: the totals and the rest of the page under them arrive together.
        setView(next);
        onSettled();
      });
    return () => {
      live = false;
      window.clearTimeout(late);
      stop.abort();
    };
  }, [onSettled]);
  if (view.kind === "none") return null;
  const results = view.kind === "ready" ? view.results : null;
  return (
    <section className={styles.everyone} data-everyone={results ? (results.ready ? "ready" : "waiting") : "loading"}>
      <h2 className={styles.sectionTitle}>How everyone voted</h2>
      {!results && <p className={styles.lede}>Counting the votes...</p>}
      {results && !results.ready && (
        <p className={styles.lede} data-everyone-waiting>
          Results appear once more people have voted.
        </p>
      )}
      {results?.ready && (
        <>
          <ul className={styles.figures}>
            <li>
              <strong data-everyone-voters>{results.voters.toLocaleString("en-US")}</strong>
              <span>{results.voters === 1 ? "person has voted" : "people have voted"}</span>
            </li>
            {results.mostPopular && (
              <li>
                <strong data-everyone-popular>{results.mostPopular.style}</strong>
                <span>is the most popular look so far, with {percent(results.mostPopular.share)} of all favourites</span>
              </li>
            )}
          </ul>
          {results.screens.map((screen) => {
            const mine = finale.find((item) => item.id === screen.id)?.favourite?.id ?? null;
            const agreed = screen.designs.find((design) => design.id === mine);
            const most = Math.max(0.0001, ...screen.designs.map((design) => design.finalShare));
            return (
              <div key={screen.id} className={styles.everyoneScreen} data-everyone-screen={screen.id}>
                <h3>{screen.label}</h3>
                {agreed && (
                  <p className={styles.agreed} data-everyone-agreed>
                    You agreed with {percent(agreed.finalShare)} of voters on this screen.
                  </p>
                )}
                <ol className={styles.bars}>
                  {screen.designs.map((design) => (
                    <li key={design.id} className={design.id === mine ? styles.barMine : undefined} data-everyone-design={design.id}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
                      <img src={design.image} alt="" width={64} height={48} />
                      <div className={styles.barBody}>
                        <div className={styles.barHead}>
                          <span className={styles.barName}>
                            {design.style ?? "Design"}
                            {design.id === mine && <em> Your favourite</em>}
                          </span>
                          <span className={styles.barNumber}>{percent(design.finalShare)} of favourites</span>
                        </div>
                        <div className={styles.barTrack} role="img" aria-label={`${percent(design.finalShare)} of voters made this their favourite`}>
                          <span style={{ width: `${Math.max(1, (design.finalShare / most) * 100)}%` }} />
                        </div>
                        <span className={styles.hint}>{design.winRate === null ? "Not shown yet" : `Picked ${percent(design.winRate)} of the times it was shown`}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
          {results.closest && (
            <div className={styles.closest} data-everyone-closest>
              <h3>The closest call so far</h3>
              <p className={styles.lede}>
                Voters were split {results.closest.aPercent} to {results.closest.bPercent} on these two ({results.closest.screenLabel}).
              </p>
              <div className={styles.closestPair}>
                {[results.closest.a, results.closest.b].map((design, index) => (
                  <figure key={design.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
                    <img src={design.image} alt={design.style ?? "Design"} />
                    <figcaption>
                      {design.style ? `${design.style}, ` : ""}
                      {index === 0 ? results.closest?.aPercent : results.closest?.bPercent}%
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
