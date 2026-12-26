"use client";

import { useEffect, useState } from "react";
import type { CommunityResults } from "@/lib/designVote/community";
import type { FinaleScreen } from "@/lib/designVote/types";
import styles from "./designVote.module.css";

// "How everyone voted": the reward for finishing. The server hands it only to a voter who has
// finished every screen, and it is totals only. (The import above is a type: nothing is bundled.)

type View = { kind: "loading" } | { kind: "none" } | { kind: "ready"; results: CommunityResults };
const percent = (share: number) => `${Math.round(share * 100)}%`;

export default function EveryoneVoted({ finale }: { finale: FinaleScreen[] }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    fetch("/api/design-vote/everyone", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => (response.ok ? { kind: "ready" as const, results: (await response.json()) as CommunityResults } : { kind: "none" as const }))
      .catch(() => ({ kind: "none" as const }))
      .then((next) => {
        if (live) setView(next);
      });
    return () => {
      live = false;
    };
  }, []);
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
                      <img src={design.image} alt="" loading="lazy" />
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
                    <img src={design.image} alt={design.style ?? "Design"} loading="lazy" />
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
