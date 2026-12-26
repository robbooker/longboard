"use client";

import { useCallback, useEffect, useState } from "react";
import type { DesignVoteState, PublicEntry } from "@/lib/designVote/types";
import DrawForm from "./DrawForm";
import styles from "./designVote.module.css";

// The voting screen. It knows designs only as an id and a picture: this file must never import the
// content file (content/designVote.ts), or the style names would be built into the page's script.
// lib/__tests__/designVoteBlind.test.ts checks that.

type View = { kind: "loading" } | { kind: "closed" } | { kind: "trouble" } | { kind: "ready"; state: DesignVoteState };
const TROUBLE = "We could not save that pick. Please try again.";

async function readState(): Promise<View> {
  try {
    const response = await fetch("/api/design-vote/state", { cache: "no-store", credentials: "same-origin" });
    if (response.status === 403) return { kind: "closed" };
    if (!response.ok) return { kind: "trouble" };
    return { kind: "ready", state: (await response.json()) as DesignVoteState };
  } catch {
    return { kind: "trouble" };
  }
}

export default function DesignVote() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState<PublicEntry | null>(null);
  const [drawOpen, setDrawOpen] = useState(false);

  const load = useCallback(async () => setView(await readState()), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoom(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  const state = view.kind === "ready" ? view.state : null;
  const turn = state?.turn ?? null;

  const send = async (winner: string | null) => {
    if (!turn || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/design-vote/pick", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ screen: turn.screenId, a: turn.left.id, b: turn.right.id, winner }),
      });
      const body = (await response.json().catch(() => null)) as { state?: DesignVoteState; message?: string } | null;
      if (body?.state) setView({ kind: "ready", state: body.state });
      else if (response.status === 401) await load();
      else setNotice(body?.message ?? TROUBLE);
    } catch {
      setNotice(TROUBLE);
    } finally {
      setBusy(false);
    }
  };

  if (view.kind === "loading") return <p className={styles.lede}>Loading the designs...</p>;
  if (view.kind === "closed")
    return (
      <>
        <h1 className={styles.title}>Voting is not open yet</h1>
        <p className={styles.lede}>Please come back soon.</p>
      </>
    );
  if (!state)
    return (
      <>
        <h1 className={styles.title}>Something went wrong</h1>
        <p className={styles.lede}>This is a problem on our side. Please try again in a few minutes.</p>
        <button type="button" className={styles.quiet} onClick={() => void load()}>
          Try again
        </button>
      </>
    );

  const entered = () => setView({ kind: "ready", state: { ...state, draw: { ...state.draw, entered: true } } });
  const draw = state.draw.entered ? (
    <p className={styles.entered} data-draw-entered>
      You are in the draw.
    </p>
  ) : state.draw.offered ? (
    <DrawForm prizeLine={state.draw.prizeLine} finished={state.done} onEntered={entered} />
  ) : null;

  if (state.done)
    return (
      <div data-design-vote="done">
        <h1 className={styles.title}>Thank you. Your votes are in.</h1>
        <p className={styles.lede}>Here are the designs you liked best.</p>
        <ul className={styles.favourites}>
          {state.favourites.map((favourite) => (
            <li key={favourite.screen} data-favourite={favourite.entry?.id ?? ""}>
              <h2>{favourite.screen}</h2>
              {favourite.entry ? (
                // eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote
                <img src={favourite.entry.image} alt={`Your favourite for ${favourite.screen}`} />
              ) : (
                <p className={styles.lede}>No favourite picked.</p>
              )}
              {favourite.style && <p className={styles.style}>{favourite.style}</p>}
            </li>
          ))}
        </ul>
        {draw}
      </div>
    );

  if (!turn)
    return (
      <>
        <h1 className={styles.title}>Nothing to vote on yet</h1>
        <p className={styles.lede}>Please come back soon.</p>
      </>
    );

  const sides: Array<{ entry: PublicEntry; name: string }> = [
    { entry: turn.left, name: "first" },
    { entry: turn.right, name: "second" },
  ];
  return (
    <div data-design-vote="voting">
      <h1 className={styles.title}>Which design do you like better?</h1>
      <p className={styles.progress} data-progress>
        Screen {turn.screenNumber} of {state.screens}, pick {turn.pick} of {turn.picks}
      </p>
      <p className={styles.lede}>{turn.screenLabel}</p>
      <div className={styles.pair}>
        {sides.map(({ entry, name }) => (
          <section key={entry.id} className={styles.card} data-entry-id={entry.id}>
            <button type="button" className={styles.picture} onClick={() => setZoom(entry)} aria-label={`Enlarge the ${name} design`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
              <img src={entry.image} alt={`The ${name} design`} />
            </button>
            <div className={styles.actions}>
              <button type="button" className={styles.choose} disabled={busy} onClick={() => void send(entry.id)} data-pick>
                I like this one
              </button>
              <button type="button" className={styles.quiet} onClick={() => setZoom(entry)} data-enlarge>
                Enlarge
              </button>
            </div>
          </section>
        ))}
      </div>
      <div className={styles.under}>
        <button type="button" className={styles.quiet} disabled={busy} onClick={() => void send(null)} data-skip>
          Skip
        </button>
        <span className={styles.hint}>You can stop any time and come back. Your picks are saved.</span>
      </div>
      {notice && (
        <p className={styles.notice} role="alert">
          {notice}
        </p>
      )}
      {(state.draw.offered || state.draw.entered) && (
        <div className={styles.drawAside}>
          {state.draw.entered || drawOpen ? (
            draw
          ) : (
            <button type="button" className={styles.quiet} onClick={() => setDrawOpen(true)} data-draw-open>
              Enter the prize draw
            </button>
          )}
        </div>
      )}
      {zoom && (
        <div className={styles.zoom} role="dialog" aria-modal="true" aria-label="Enlarged design" onClick={() => setZoom(null)} data-zoom>
          {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
          <img src={zoom.image} alt="Enlarged design" />
          <button type="button" className={styles.choose} onClick={() => setZoom(null)} autoFocus>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
