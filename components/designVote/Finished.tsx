"use client";

import { useCallback, useState, type CSSProperties } from "react";
import type { DesignVoteState, RevealedEntry } from "@/lib/designVote/types";
import CommentForm from "./CommentForm";
import DrawForm from "./DrawForm";
import EveryoneVoted from "./EveryoneVoted";
import Lightbox, { type LightboxItem } from "./Lightbox";
import styles from "./designVote.module.css";

// The finished page: a thank you, the card with the video (at the top, where it is seen without
// scrolling: Liz, Dec 29), the voter's favourite and runners-up for each screen, how everyone voted,
// every design, the optional question and the prize draw.
// Code names appear here and only here: the server sends them once every screen is finished.

type Zoom = { items: LightboxItem[]; index: number };

export default function Finished({ state, entered, onEntered }: { state: DesignVoteState; entered: boolean; onEntered: () => void }) {
  const finale = state.finale ?? [];
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [gallery, setGallery] = useState(false);
  const [commented, setCommented] = useState(state.commented);
  // "How everyone voted" is as tall as its totals, which arrive after the page is drawn. What
  // comes under it is drawn once it has settled, so no form or button there is ever seen to move.
  const [settled, setSettled] = useState(false);
  const everyoneSettled = useCallback(() => setSettled(true), []);
  const item = (entry: RevealedEntry, note?: string): LightboxItem => ({ image: entry.image, label: entry.style, note });
  const everything = finale.flatMap((screen) => screen.all.map((entry) => ({ entry, item: item(entry, `${screen.label}${entry.mark === "favourite" ? ", your favorite" : entry.mark === "runner-up" ? ", your runner-up" : ""}`) })));
  const noteClick = () => {
    // Counted once per voter on the server; nothing else is sent.
    void fetch("/api/design-vote/offer-click", { method: "POST", credentials: "same-origin", keepalive: true }).catch(() => undefined);
  };

  return (
    <div data-design-vote="done">
      <h1 className={styles.title}>Thank you. Your votes are in.</h1>
      {state.offer && (
        <aside className={styles.offer} data-offer>
          <div className={styles.offerPicture}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Rob's own picture, the one on the video's page */}
            <img src="/webinar/rob-booker.jpg" alt="Rob Booker" width={480} height={480} />
            <svg viewBox="0 0 72 72" aria-hidden="true">
              <circle cx="36" cy="36" r="36" />
              <path d="M29 22v28l23-14z" />
            </svg>
          </div>
          <div className={styles.offerWords}>
            <p className={styles.offerKicker}>Free video from Rob, about 9 minutes</p>
            <h2>Join the Booker Stock Club and get the Booker App for $1</h2>
            <p>It is $1, one time. No monthly fees and no renewal. Watch the video to see what is inside.</p>
            {/* The one link covers the whole card. A new tab, so the favorites and the draw form are still here afterwards. */}
            <a className={styles.choose} href={state.offer.href} target="_blank" rel="noopener" onClick={noteClick} data-offer-link>
              Watch the free video
            </a>
            <ul>
              <li>Rob&apos;s stock of the day and short of the day</li>
              <li>Real-time alerts on your phone and computer</li>
              <li>A Monday morning webinar before the market opens</li>
            </ul>
          </div>
        </aside>
      )}
      <p className={styles.lede}>Here are the looks you liked best. Tap any picture to see it large.</p>
      <ul className={styles.favourites}>
        {finale.map((screen) => (
          <li key={screen.id} data-favourite={screen.favourite?.id ?? ""} data-finale-screen={screen.id} style={{ "--dv-w": screen.shape.width, "--dv-h": screen.shape.height } as CSSProperties}>
            <h2>{screen.label}</h2>
            {screen.favourite ? (
              <button type="button" className={styles.picture} onClick={() => setZoom({ items: [item(screen.favourite as RevealedEntry, "your favorite"), ...screen.runnersUp.map((entry) => item(entry, "your runner-up"))], index: 0 })}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
                <img src={screen.favourite.image} alt={`Your favorite for ${screen.label}`} width={screen.shape.width} height={screen.shape.height} />
              </button>
            ) : (
              <p className={styles.lede}>No favorite picked.</p>
            )}
            {screen.favourite?.style && (
              <p className={styles.style} data-favourite-name>
                Your favorite: {screen.favourite.style}
              </p>
            )}
            {screen.runnersUp.length > 0 && (
              <div className={styles.runners}>
                <span className={styles.hint}>{screen.runnersUp.length === 1 ? "Your runner-up" : "Your runners-up"}</span>
                <div>
                  {screen.runnersUp.map((entry, index) => (
                    <button key={entry.id} type="button" className={styles.thumb} data-runner-up={entry.id} onClick={() => setZoom({ items: screen.runnersUp.map((runner) => item(runner, "your runner-up")), index })}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
                      <img src={entry.image} alt={entry.style ? `Runner-up: ${entry.style}` : "Runner-up"} width={screen.shape.width} height={screen.shape.height} />
                      {entry.style && <span>{entry.style}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      <EveryoneVoted finale={finale} onSettled={everyoneSettled} />

      {settled && (
        <>
          <section className={styles.gallerySection}>
            <button type="button" className={styles.quiet} onClick={() => setGallery((open) => !open)} aria-expanded={gallery} data-gallery-toggle>
              {gallery ? "Hide the designs" : "See all the designs"}
            </button>
            {gallery &&
              finale.map((screen) => (
                <div key={screen.id} data-gallery-screen={screen.id}>
                  <h3 className={styles.galleryTitle}>{screen.label}</h3>
                  <div className={styles.gallery}>
                    {screen.all.map((entry) => (
                      <button key={entry.id} type="button" className={`${styles.thumb} ${entry.mark ? styles.thumbMarked : ""}`} data-gallery-design={entry.id} data-mark={entry.mark ?? ""} onClick={() => setZoom({ items: everything.map((each) => each.item), index: everything.findIndex((each) => each.entry.id === entry.id) })}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
                        <img src={entry.image} alt={entry.style ?? "Design"} />
                        <span>
                          {entry.style ?? ""}
                          {entry.mark === "favourite" && <em> Your favorite</em>}
                          {entry.mark === "runner-up" && <em> Your runner-up</em>}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
          </section>

          {commented ? (
            <p className={styles.entered} data-comment-sent>
              Thank you. That helps.
            </p>
          ) : (
            <CommentForm onSent={() => setCommented(true)} />
          )}

          {entered ? (
            <p className={styles.entered} data-draw-entered>
              You are in the draw.
            </p>
          ) : state.draw.offered ? (
            <DrawForm prizeLine={state.draw.prizeLine} finished onEntered={onEntered} />
          ) : null}

        </>
      )}

      {zoom && <Lightbox items={zoom.items} index={zoom.index} onIndex={(index) => setZoom({ ...zoom, index })} onClose={() => setZoom(null)} />}
    </div>
  );
}
