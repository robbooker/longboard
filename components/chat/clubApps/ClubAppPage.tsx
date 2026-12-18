"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BIG_TRADES, FREE_WILLY, PROJECT_5K, type ClubAppId } from "@/lib/clubApps";
import styles from "./ClubAppPage.module.css";

type CodeState = { kind: "loading" } | { kind: "denied" } | { kind: "error" } | { kind: "ready"; code: string };

export type ClubAppPageProps = {
  app: ClubAppId;
  /** Smaller padding inside a Quad pane or Six card. */
  compact?: boolean;
};

/** The Booker Stock Club apps (lib/clubApps.ts): Free Willy, The $5,000 Project and Big Trades. */
export default function ClubAppPage({ app, compact = false }: ClubAppPageProps) {
  return (
    <div className={`${styles.page} ${compact ? styles.compact : ""}`} data-club-app={app}>
      <div className={styles.inner}>
        {app === "free-willy" ? <FreeWilly /> : app === "project-5k" ? <Project5k /> : <BigTrades />}
      </div>
    </div>
  );
}

function Header({ kicker, title, lede, coming = false }: { kicker: string; title: string; lede: string; coming?: boolean }) {
  return (
    <header className={styles.header}>
      <p className={coming ? `${styles.kicker} ${styles.coming}` : styles.kicker} data-club-app-kicker>
        {kicker}
      </p>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.lede}>{lede}</p>
    </header>
  );
}

function Terms({ items }: { items: ReadonlyArray<{ term: string; text: string }> }) {
  return (
    <dl className={styles.terms}>
      {items.map((item) => (
        <div key={item.term}>
          <dt>{item.term}</dt>
          <dd>{item.text}</dd>
        </div>
      ))}
    </dl>
  );
}

function useFreeWillyCode() {
  const [state, setState] = useState<CodeState>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    fetch("/api/chat/free-willy", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!live) return;
        if (res.status === 401 || res.status === 403) return setState({ kind: "denied" });
        const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
        if (!live) return;
        if (!res.ok || typeof body?.code !== "string") return setState({ kind: "error" });
        setState({ kind: "ready", code: body.code });
      })
      .catch(() => live && setState({ kind: "error" }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

function FreeWilly() {
  const state = useFreeWillyCode();
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const preRef = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(async () => {
    if (state.kind !== "ready") return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(state.code);
      ok = true;
    } catch {
      // No clipboard permission: select the code so the member can copy it by hand.
      const pre = preRef.current;
      const selection = window.getSelection();
      if (pre && selection) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    setCopied(ok ? "done" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied("idle"), 4000);
  }, [state]);

  const copyButton = (
    <button type="button" className={styles.copy} onClick={copy} disabled={state.kind !== "ready"} data-free-willy-copy>
      {copied === "done" ? "Copied" : "Copy code"}
    </button>
  );

  return (
    <>
      <Header kicker={FREE_WILLY.kicker} title={FREE_WILLY.title} lede={FREE_WILLY.lede} />

      <section className={styles.section} aria-labelledby="free-willy-steps">
        <h2 className={styles.h2} id="free-willy-steps">
          {FREE_WILLY.stepsTitle}
        </h2>
        <ol className={styles.steps} data-free-willy-steps>
          {FREE_WILLY.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className={styles.copyRow}>
          {copyButton}
          <span className={styles.copyStatus} role="status">
            {copied === "done" ? "The code is on your clipboard. Paste it into the Pine Editor." : copied === "failed" ? "The code is selected below. Copy it with your keyboard or a long press." : ""}
          </span>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="free-willy-draws">
        <h2 className={styles.h2} id="free-willy-draws">
          {FREE_WILLY.drawsTitle}
        </h2>
        <Terms items={FREE_WILLY.draws} />
        <p className={styles.soft}>{FREE_WILLY.settings}</p>
      </section>

      <section className={styles.section} aria-labelledby="free-willy-code">
        <div className={styles.codeHead}>
          <h2 className={styles.h2} id="free-willy-code">
            {FREE_WILLY.codeTitle}
          </h2>
          {copyButton}
        </div>
        {state.kind === "ready" ? (
          <pre ref={preRef} className={styles.code} tabIndex={0} aria-label="Free Willy indicator code" data-free-willy-code>
            <code>{state.code}</code>
          </pre>
        ) : (
          <p className={styles.soft} data-free-willy-code-state={state.kind}>
            {state.kind === "loading" ? "Loading the code…" : state.kind === "denied" ? "The indicator is part of the Booker Stock Club." : "The code didn't load. Please try again in a minute."}
          </p>
        )}
      </section>

      <p className={styles.note}>{FREE_WILLY.note}</p>
    </>
  );
}

function Project5k() {
  return (
    <>
      <Header kicker={PROJECT_5K.kicker} title={PROJECT_5K.title} lede={PROJECT_5K.lede} coming />
      <section className={styles.section} aria-label="What we'll be doing">
        <Terms items={PROJECT_5K.points} />
      </section>
      <p className={styles.when} data-club-app-when>
        {PROJECT_5K.when}
      </p>
      <p className={styles.note}>{PROJECT_5K.note}</p>
    </>
  );
}

function BigTrades() {
  return (
    <>
      <Header kicker={BIG_TRADES.kicker} title={BIG_TRADES.title} lede={BIG_TRADES.lede} coming />
      <p className={styles.when} data-club-app-when>
        {BIG_TRADES.when}
      </p>
      <p className={styles.note}>{BIG_TRADES.note}</p>
    </>
  );
}
