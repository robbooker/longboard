"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { DesignVoteState, PublicEntry } from "@/lib/designVote/types";
import DrawForm from "./DrawForm";
import Finished from "./Finished";
import Lightbox from "./Lightbox";
import styles from "./designVote.module.css";

// The voting screen. It knows designs only as an id and a picture: no file here may import the
// content file (content/designVote.ts), or the code names would be built into the page's script.
// lib/__tests__/designVoteBlind.test.ts checks that.

type View = { kind: "loading" } | { kind: "closed" } | { kind: "ended" } | { kind: "trouble" } | { kind: "ready"; state: DesignVoteState };
const TROUBLE = "We could not save that pick. Please try again.";

async function readState(): Promise<View> {
  try {
    const response = await fetch("/api/design-vote/state", { cache: "no-store", credentials: "same-origin" });
    if (response.status === 403) return ((await response.json().catch(() => null)) as { error?: string } | null)?.error === "ended" ? { kind: "ended" } : { kind: "closed" };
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
  // An admin's preview while the vote is closed: the server saves nothing, so the picks made so far
  // (and "entered the draw") live here, for as long as the page is open.
  const previewPicks = useRef<Array<{ screen: string; a: string; b: string; winner: string | null }>>([]);
  const [previewEntered, setPreviewEntered] = useState(false);
  // How long a choice takes: from the moment both pictures of a pair have loaded to the tap.
  const timing = useRef<{ pair: string; loaded: Set<string>; readyAt: number | null }>({ pair: "", loaded: new Set(), readyAt: null });

  const load = useCallback(async () => setView(await readState()), []);
  useEffect(() => {
    void load();
  }, [load]);

  const state = view.kind === "ready" ? view.state : null;
  const turn = state?.turn ?? null;
  const pairKey = turn ? `${turn.screenId}:${turn.left.id}:${turn.right.id}` : "";

  // The last pick is often made far down the page (two tall pictures, stacked on a phone), and the
  // finished page would open at that same place. It opens at its top; a reload keeps the voter's place.
  const voting = useRef(false);
  const done = state?.done ?? false;
  useLayoutEffect(() => {
    if (turn) voting.current = true;
    else if (done && voting.current) {
      voting.current = false;
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [turn, done]);

  const pictureLoaded = (id: string) => {
    if (timing.current.pair !== pairKey) timing.current = { pair: pairKey, loaded: new Set(), readyAt: null };
    timing.current.loaded.add(id);
    if (timing.current.loaded.size >= 2 && timing.current.readyAt === null) timing.current.readyAt = performance.now();
  };

  const send = async (winner: string | null) => {
    if (!turn || busy) return;
    setBusy(true);
    setNotice("");
    const decisionMs = timing.current.pair === pairKey && timing.current.readyAt !== null ? Math.round(performance.now() - timing.current.readyAt) : null;
    const pick = { screen: turn.screenId, a: turn.left.id, b: turn.right.id, winner };
    try {
      const response = await fetch("/api/design-vote/pick", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...pick, decisionMs, width: window.innerWidth, ...(state?.preview ? { previewPicks: previewPicks.current } : {}) }),
      });
      const body = (await response.json().catch(() => null)) as { state?: DesignVoteState; message?: string; error?: string } | null;
      if (response.status === 201 && state?.preview) previewPicks.current = [...previewPicks.current, pick];
      if (body?.state) setView({ kind: "ready", state: body.state });
      else if (response.status === 401 || body?.error === "ended" || body?.error === "closed") await load();
      else setNotice(body?.message ?? TROUBLE);
    } catch {
      setNotice(TROUBLE);
    } finally {
      setBusy(false);
    }
  };

  if (view.kind === "loading") return <p className={styles.lede}>Loading the designs...</p>;
  if (view.kind === "ended") return <h1 className={styles.title}>Voting has closed. Thank you.</h1>;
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

  const entered = () => (state.preview ? setPreviewEntered(true) : setView({ kind: "ready", state: { ...state, draw: { ...state.draw, entered: true } } }));
  const isEntered = state.draw.entered || (state.preview && previewEntered);
  const previewNote = state.preview ? (
    <p className={styles.note} data-preview-note>
      Preview, not saved. Voting is closed to everyone else, and nothing you pick or enter here is kept.
    </p>
  ) : null;

  if (state.skippedAll)
    return (
      <div data-design-vote="skipped">
        {previewNote}
        <h1 className={styles.title}>Thank you.</h1>
        <p className={styles.lede} data-skipped-all>
          Pick at least one design to see the results.
        </p>
      </div>
    );

  if (state.done)
    return (
      <>
        {previewNote}
        <Finished state={state} entered={isEntered} onEntered={entered} />
      </>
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
      {previewNote}
      <p className={styles.intro} data-intro>
        We are redesigning the Booker App. Help us pick the look. Two designs at a time, choose the one you like better. There are three screens with nine quick picks each, about five minutes in all.
      </p>
      <h1 className={styles.title}>Which design do you like better?</h1>
      <p className={styles.progress} data-progress>
        Screen {turn.screenNumber} of {state.screens}, pick {turn.pick} of {turn.picks}
      </p>
      <p className={styles.lede}>{turn.screenLabel}</p>
      {/* The pictures' shape, for the stylesheet: a picture's place is kept before it arrives, so the buttons never move. */}
      <div className={styles.pair} style={{ "--dv-w": turn.shape.width, "--dv-h": turn.shape.height } as CSSProperties}>
        {sides.map(({ entry, name }) => (
          <section key={entry.id} className={styles.card} data-entry-id={entry.id}>
            <button type="button" className={styles.picture} onClick={() => setZoom(entry)} aria-label={`Enlarge the ${name} design`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
              <img key={entry.id} src={entry.image} alt={`The ${name} design`} width={turn.shape.width} height={turn.shape.height} onLoad={() => pictureLoaded(entry.id)} />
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
      {(state.draw.offered || isEntered) && (
        <div className={styles.drawAside}>
          {isEntered ? (
            <p className={styles.entered} data-draw-entered>
              You are in the draw.
            </p>
          ) : drawOpen ? (
            <DrawForm prizeLine={state.draw.prizeLine} finished={false} onEntered={entered} />
          ) : (
            <button type="button" className={styles.quiet} onClick={() => setDrawOpen(true)} data-draw-open>
              Enter the prize draw
            </button>
          )}
        </div>
      )}
      {zoom && <Lightbox items={[{ image: zoom.image }]} index={0} onIndex={() => undefined} onClose={() => setZoom(null)} />}
    </div>
  );
}
