"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "@/app/tv/tv.module.css";
import { forgetTvConfirmToken } from "@/lib/tv/confirmToken";

/** The id of the sign-up band; the header's Subscribe button links to it. */
export const TV_SUBSCRIBE_ID = "tv-subscribe";

type BandState = { kind: "idle" | "sending" | "done" } | { kind: "error"; message: string };

const FAILED = "Something went wrong. Please try again.";

/** The sign-up band: one email field and a button. The confirm email does the rest. */
/** `line`: what the emails are about, on a page where "a new episode" would mean something else. */
export function TvSubscribeBand({ source, line = "Get an email when a new episode comes out." }: { source: "home" | "series" | "episode"; line?: string }) {
  const [state, setState] = useState<BandState>({ kind: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);

  // The header's Subscribe button jumps here; put the cursor in the field too.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("[data-tv-subscribe-link]") : null;
      if (target) window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === "sending") return;
    const form = new FormData(event.currentTarget);
    setState({ kind: "sending" });
    try {
      const res = await fetch("/api/tv/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: String(form.get("email") ?? ""), source, tv_hp: String(form.get("tv_hp") ?? "") }),
      });
      if (res.ok) {
        setState({ kind: "done" });
        return;
      }
      const json = (await res.json().catch(() => null)) as { message?: unknown } | null;
      setState({ kind: "error", message: typeof json?.message === "string" && json.message ? json.message : FAILED });
    } catch {
      setState({ kind: "error", message: FAILED });
    }
  }

  return (
    <section className={`${styles.subBand} ${styles.pad}`} id={TV_SUBSCRIBE_ID} aria-labelledby="tv-subscribe-title" data-tv-subscribe-band={source}>
      <div className={styles.subText}>
        <h2 className={styles.h2} id="tv-subscribe-title">
          New episodes, by email
        </h2>
        <p className={styles.soft}>{line}</p>
      </div>
      {state.kind === "done" ? (
        <p className={styles.subDone} role="status" data-tv-subscribe-done>
          Check your inbox to confirm.
        </p>
      ) : (
        <form className={styles.subForm} onSubmit={submit} data-tv-subscribe-form>
          <label className={styles.srOnly} htmlFor={`tv-subscribe-email-${source}`}>
            Email address
          </label>
          <input
            ref={inputRef}
            id={`tv-subscribe-email-${source}`}
            className={styles.subInput}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            required
            maxLength={320}
            aria-describedby={state.kind === "error" ? "tv-subscribe-error" : undefined}
            onInput={() => state.kind === "error" && setState({ kind: "idle" })}
          />
          {/* Left empty by people (it is hidden); robots fill it in. */}
          <div className={styles.hp} aria-hidden="true">
            <label>
              Leave this empty
              <input type="text" name="tv_hp" tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>
          <button type="submit" className={styles.b1} disabled={state.kind === "sending"} data-tv-subscribe-submit>
            {state.kind === "sending" ? "Sending…" : "Subscribe"}
          </button>
          {state.kind === "error" ? (
            <p className={styles.subError} id="tv-subscribe-error" role="alert" data-tv-subscribe-error>
              {state.message}
            </p>
          ) : null}
        </form>
      )}
    </section>
  );
}

const NOTICES: Record<string, string> = {
  confirmed: "You’re subscribed. We’ll email you when a new episode comes out.",
  expired: "That confirm link has expired. Enter your email again and we’ll send a new one.",
  invalid: "That confirm link didn’t work. Enter your email again and we’ll send a new one.",
  error: "Something went wrong. Please open the link from your email again in a minute.",
};

/** The note after the confirm link (?subscribe=confirmed and friends); the address is then tidied. */
export function TvSubscribeNotice() {
  const [notice, setNotice] = useState<{ kind: string; text: string } | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    const kind = url.searchParams.get("subscribe");
    if (!kind) return;
    const text = NOTICES[kind];
    if (text) setNotice({ kind, text });
    // The confirm page kept the token for reloads (lib/tv/confirmAddress.ts); it is used up now.
    if (kind === "confirmed") {
      let storage: Storage | null = null;
      try {
        storage = window.sessionStorage;
      } catch {
        // Storage is blocked.
      }
      forgetTvConfirmToken(storage);
    }
    url.searchParams.delete("subscribe");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  if (!notice) return null;
  return (
    <div className={styles.notice} role="status" data-tv-subscribe-notice={notice.kind}>
      <p>{notice.text}</p>
      <button type="button" onClick={() => setNotice(null)} aria-label="Close">
        ×
      </button>
    </div>
  );
}
