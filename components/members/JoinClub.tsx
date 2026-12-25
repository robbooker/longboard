"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CODE_DIGITS, JOIN_DOORS, OLD_CODE_DIGITS, doorLandingPath, doorLongboardLoginHref, parseJoinNext, type JoinDoorKey } from "@/lib/members/doors";
import type { MembershipItem } from "@/lib/members/welcome";
import MembershipItems from "./MembershipItems";
import styles from "./JoinClub.module.css";

type Step = "confirming" | "onetap" | "email" | "code" | "name" | "longboard" | "slow" | "limited" | "inactive";

const POLL_MS = 2500;
const POLL_FOR_MS = 90_000;

const MESSAGES: Record<string, string> = {
  too_many_codes: "That's a lot of codes. Please wait a few minutes and try again.",
  door_busy: "We're busy right now. Please try again in a few minutes.",
  invalid_name: "Enter your name (no links, letters and numbers only).",
  email_unavailable: "We couldn't send the email just now. Please try again in a minute.",
  wrong_code: "That code isn't right. Check the latest email and try again.",
  code_expired: "That code has expired. Send yourself a new one.",
  code_length: "Codes are eight digits. Enter all eight, or send yourself a new one.",
  too_many_attempts: "Too many tries with that code. Send yourself a new one.",
  too_many_tries: "That's a lot of tries. Please wait a while and try again.",
};

// An older six-digit code can still be sent in, so its owner is told codes are eight digits now.
// No maxLength: a pasted code with spaces or a dash is cut to its digits, not cut short.
const CODE_PATTERN = `\\d{${OLD_CODE_DIGITS}}|\\d{${CODE_DIGITS}}`;

/** #384/#545: email-code sign-in (confirm purchase for club, email a code, pick a chat name). */
export default function JoinClub({
  door = "club",
  stage = false,
  sessionId,
  initialEmail,
  fontClass,
  leadItems,
  innerCircle = null,
  upgradeHref = null,
  next = null,
}: {
  door?: JoinDoorKey;
  /** The club door only: an allow-listed page to return to after sign-in (parseJoinNext), e.g. the upgrade page. */
  next?: string | null;
  stage?: boolean;
  sessionId: string | null;
  initialEmail: string | null;
  fontClass: string;
  /** A list shown under the lead (the club door: clubItems, worked out on the server). */
  leadItems?: readonly MembershipItem[];
  /** The Inner Circle items, for a known Inner Circle member (membershipExtras). */
  innerCircle?: readonly MembershipItem[] | null;
  /** The upgrade page, for a known club-only member (membershipExtras). */
  upgradeHref?: string | null;
}) {
  const config = JOIN_DOORS[door];
  // Liz, 12-18: a visitor sent here by the upgrade page goes back to it once signed in.
  const returnTo = door === "club" ? parseJoinNext(next) : null;
  const landingPath = returnTo ?? doorLandingPath(door, stage);
  const longboardHref = returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : doorLongboardLoginHref(door, stage);
  const message = useCallback(
    (error: unknown) => {
      if (error === "no_purchase") return config.notFoundMessage;
      if (error === "no_access") return config.noAccessMessage;
      return (typeof error === "string" && MESSAGES[error]) || "Something went wrong. Please try again.";
    },
    [config],
  );
  const [step, setStep] = useState<Step>(config.supportsCheckout && (sessionId || initialEmail) ? "confirming" : "email");
  const [doorName, setDoorName] = useState("");
  const [email, setEmail] = useState(initialEmail ?? "");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const pollEmail = useRef<string | null>(sessionId ? null : initialEmail);
  const nextRef = useRef(landingPath);

  const sendCode = useCallback(async (to: string) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/members/join/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: to,
          ...(config.collectsName ? { name: doorName.trim() } : {}),
          ...(door === "club" ? {} : { door }),
          ...(stage && config.supportsStage ? { stage: "1" } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        setSentTo(to);
        setStep("code");
      } else if (body.error === "no_purchase" && config.supportsCheckout) {
        // The webhook may still be on its way: wait for it, then send.
        pollEmail.current = to;
        setStep("confirming");
      } else if (body.error === "longboard_account") setStep("longboard");
      else setError(message(body.error));
    } catch {
      setError(message(null));
    } finally {
      setBusy(false);
    }
  }, [config.collectsName, config.supportsCheckout, config.supportsStage, door, doorName, message, stage]);

  // "We're confirming your purchase…": ask every few seconds until the purchase is in.
  useEffect(() => {
    if (step !== "confirming") return;
    let stopped = false;
    const started = Date.now();
    const query = () =>
      sessionId && !pollEmail.current ? `session_id=${encodeURIComponent(sessionId)}` : `email=${encodeURIComponent(pollEmail.current ?? "")}`;
    const tick = async () => {
      if (stopped) return;
      try {
        const response = await fetch(`/api/members/join/status?${query()}`, { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (stopped) return;
        // Too many checks from this connection: stop asking at once and say so. "Check again" starts over.
        if (response.status === 429) return setStep("limited");
        if (body.status === "signed_in") return window.location.assign(nextRef.current);
        if (body.status === "longboard_account") return setStep("longboard");
        if (body.status === "inactive") return setStep("inactive");
        if (body.status === "ready") {
          const to = typeof body.email === "string" ? body.email : pollEmail.current;
          if (to) {
            setEmail(to);
            // Came back from waiting after they asked for a code: send it now.
            if (pollEmail.current) return void sendCode(to);
          }
          // #390: straight from checkout, no chat account yet: one tap, no email to type.
          return setStep(body.oneTap === true ? "onetap" : "email");
        }
      } catch {
        /* keep trying */
      }
      if (Date.now() - started > POLL_FOR_MS) return setStep("slow");
      setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stopped = true;
    };
  }, [step, sessionId, sendCode]);

  // #390: the thank-you page's one tap: a short-lived welcome token from the checkout session, spent at once.
  const openWithCheckout = async () => {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try {
      const issued = await fetch("/api/members/join/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });
      const made = await issued.json().catch(() => ({}));
      if (!issued.ok || typeof made.token !== "string") {
        if (made.error === "longboard_account") return setStep("longboard");
        if (made.error === "no_access") return setStep("inactive");
        // Already used, too old or already signed up: the code sign-in still works.
        return setStep("email");
      }
      const response = await fetch("/api/members/join/welcome", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ t: made.token }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (body.error === "longboard_account") return setStep("longboard");
        if (body.error === "no_access") return setStep("inactive");
        return setStep("email");
      }
      if (body.needsName) {
        setName(typeof body.name === "string" ? body.name : "");
        return setStep("name");
      }
      window.location.assign(returnTo ?? body.next ?? landingPath);
    } catch {
      setError(message(null));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/members/join/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: sentTo ?? email,
          code: code.trim(),
          ...(config.collectsName && doorName.trim() ? { name: doorName.trim() } : {}),
          ...(door === "club" ? {} : { door }),
          ...(stage && config.supportsStage ? { stage: "1" } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (body.error === "longboard_account") return setStep("longboard");
        return setError(message(body.error));
      }
      if (typeof body.next === "string") nextRef.current = returnTo ?? body.next;
      if (body.needsName) {
        if (typeof body.name === "string" && body.name) setName(body.name);
        return setStep("name");
      }
      window.location.assign(returnTo ?? body.next ?? landingPath);
    } catch {
      setError(message(null));
    } finally {
      setBusy(false);
    }
  };

  const saveName = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/chat/member", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: name.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) return setError(typeof body.error === "string" ? body.error : message(null));
      window.location.assign(nextRef.current);
    } catch {
      setError(message(null));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${styles.page} ${fontClass}`} data-join-step={step}>
      <header className={styles.header}>
        <span className={styles.wordmark}>
          <span aria-hidden="true" className={styles.mark}>{config.wordmarkLetter}</span> {config.wordmark}
        </span>
        <span className={styles.note}>MEMBER CHAT</span>
      </header>
      <main className={styles.main}>
        <section className={styles.intro}>
          <p className={styles.eyebrow}>{config.eyebrow}</p>
          <h1>{config.heading}</h1>
          <p className={styles.lead}>{config.lead}</p>
          {leadItems && leadItems.length > 0 && <MembershipItems items={leadItems} innerCircle={innerCircle} upgradeHref={upgradeHref} />}
          {config.leadAfter && <p className={styles.lead}>{config.leadAfter}</p>}
          <ol className={styles.steps} aria-label="Steps">
            {config.supportsCheckout ? (
              <>
                <li className={step === "confirming" ? styles.now : ""}>Confirm your purchase</li>
                <li className={step === "onetap" || step === "email" || step === "code" ? styles.now : ""}>{step === "onetap" ? "Open the chat" : "Get a code by email"}</li>
                <li className={step === "name" ? styles.now : ""}>Pick your chat name</li>
              </>
            ) : (
              <>
                <li className={step === "email" ? styles.now : ""}>{config.collectsName ? "Enter your name and email" : "Enter your email"}</li>
                <li className={step === "code" ? styles.now : ""}>Enter your code</li>
                <li className={step === "name" ? styles.now : ""}>Pick your chat name</li>
              </>
            )}
          </ol>
        </section>
        <section className={styles.card} aria-live="polite">
          {step === "confirming" && (
            <div role="status">
              <span className={styles.spinner} aria-hidden="true" />
              <h2>We&rsquo;re confirming your purchase&hellip;</h2>
              <p className={styles.muted}>This usually takes a few seconds. Keep this page open.</p>
            </div>
          )}
          {step === "limited" && (
            <div>
              <h2>Please wait a few minutes</h2>
              <p className={styles.muted}>
                We&rsquo;ve checked a lot of times from your connection, so we&rsquo;re taking a short break. Your payment is not affected. Wait a few minutes, then press Check again.
              </p>
              <button className={styles.button} type="button" onClick={() => setStep(pollEmail.current || sessionId ? "confirming" : "email")}>
                Check again
              </button>
              <button className={styles.link} type="button" onClick={() => { pollEmail.current = null; setStep("email"); }}>
                Use a different email
              </button>
            </div>
          )}
          {step === "slow" && (
            <div>
              <h2>Still confirming&hellip;</h2>
              <p className={styles.muted}>
                Your payment can take a minute to reach us. Try again, or check that you used the same email you bought with.
              </p>
              <button className={styles.button} type="button" onClick={() => setStep(pollEmail.current || sessionId ? "confirming" : "email")}>
                Check again
              </button>
              <button className={styles.link} type="button" onClick={() => { pollEmail.current = null; setStep("email"); }}>
                Use a different email
              </button>
            </div>
          )}
          {step === "inactive" && (
            <div>
              <h2>This purchase isn&rsquo;t active.</h2>
              <p className={styles.muted}>It may have been refunded or canceled. Write to us and we&rsquo;ll help.</p>
            </div>
          )}
          {step === "onetap" && (
            <div>
              <h2>Your purchase is confirmed.</h2>
              <p className={styles.muted}>
                Open the club chat on this device. No password, nothing to type. We also emailed you a welcome link for later.
              </p>
              <button className={styles.button} type="button" disabled={busy} onClick={() => void openWithCheckout()}>
                {busy ? "Opening…" : "Open the club chat"}
              </button>
              <button className={styles.link} type="button" disabled={busy} onClick={() => setStep("email")}>
                Use a sign-in code instead
              </button>
            </div>
          )}
          {step === "email" && (
            <form onSubmit={(e) => { e.preventDefault(); void sendCode(email.trim()); }}>
              <h2>{config.emailHeading}</h2>
              <p className={styles.muted}>{config.emailPrompt}</p>
              {config.collectsName && (
                <>
                  <label className={styles.label} htmlFor="join-door-name">Name</label>
                  <input id="join-door-name" className={styles.input} type="text" autoComplete="name" maxLength={60} required value={doorName} onChange={(e) => setDoorName(e.target.value)} />
                </>
              )}
              <label className={styles.label} htmlFor="join-email">Email</label>
              <input id="join-email" className={styles.input} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <button className={styles.button} type="submit" disabled={busy || !email.trim() || (config.collectsName && !doorName.trim())}>
                {busy ? "Sending…" : "Email me a code"}
              </button>
            </form>
          )}
          {step === "code" && (
            <form onSubmit={(e) => { e.preventDefault(); void verify(); }}>
              <h2>Check your email</h2>
              <p className={styles.muted}>We sent a code to <strong>{sentTo}</strong>. It works for 10 minutes.</p>
              <label className={styles.label} htmlFor="join-code">Eight-digit code</label>
              <input id="join-code" className={`${styles.input} ${styles.code}`} inputMode="numeric" autoComplete="one-time-code" pattern={CODE_PATTERN} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, CODE_DIGITS))} />
              <button className={styles.button} type="submit" disabled={busy || (code.length !== CODE_DIGITS && code.length !== OLD_CODE_DIGITS)}>
                {busy ? "Checking…" : config.codeButton}
              </button>
              <button className={styles.link} type="button" disabled={busy} onClick={() => sentTo && void sendCode(sentTo)}>
                Send a new code
              </button>
            </form>
          )}
          {step === "name" && (
            <form onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
              <h2>Pick your chat name</h2>
              <p className={styles.muted}>This is how other members see you. You can change it later.</p>
              <label className={styles.label} htmlFor="join-name">Chat name</label>
              <input id="join-name" className={styles.input} autoComplete="nickname" minLength={2} maxLength={28} required value={name} onChange={(e) => setName(e.target.value)} />
              <button className={styles.button} type="submit" disabled={busy || name.trim().length < 2}>
                {busy ? "Saving…" : config.nameButton}
              </button>
            </form>
          )}
          {step === "longboard" && (
            <div>
              <h2>You already have a Rob Booker Chat account.</h2>
              <p className={styles.muted}>{config.longboardMessage}</p>
              <a className={styles.button} href={longboardHref}>Sign in with your Rob Booker account</a>
            </div>
          )}
          {error && <p className={styles.error} role="alert">{error}</p>}
        </section>
      </main>
      <footer className={styles.footer}>
        <span>{config.footerLabel}</span>
        <a href="mailto:support@robbooker.com">Need a hand? ↗</a>
      </footer>
    </div>
  );
}
