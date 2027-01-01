"use client";

import { useState } from "react";
import { CHAT_SUPPORT_EMAIL } from "@/lib/chatBrand";
import styles from "./OneSignIn.module.css";

const profiles = { longboard: "Longboard", member: "Membership", shortscout: "ShortScout" };
type Profile = keyof typeof profiles;
type Props = {
  destination: string | null;
  passwordHref: string;
  scoutHref: string;
  webinarFirst: boolean;
  webinarHref: string;
};

export default function OneSignIn({
  destination,
  passwordHref,
  scoutHref,
  webinarFirst,
  webinarHref,
}: Props) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [offer, setOffer] = useState<{ choices: Profile[]; token: string } | null>(null);

  function reset() {
    setCode("");
    setSent(false);
    setStatus("");
    setOffer(null);
  }

  async function submit(send: boolean, choice?: Profile) {
    if (busy) return;
    setBusy(true);
    setStatus(send ? "Requesting a code…" : "Checking…");
    try {
      const response = await fetch(send ? "/api/members/join/code" : "/api/members/join/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          oneSignIn: true,
          ...(send ? {} : choice ? { choice, token: offer?.token } : { code }),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (choice) reset();
        if (response.status === 429) return setStatus("Too many tries. Please wait and try again.");
        if (data.error === "password_required")
          return setStatus("Use a password instead to sign in to this account.");
        if (data.error === "no_access")
          return setStatus("Sign in with ShortScout or write to support for help.");
        if (data.error === "code_refused")
          return setStatus("That code didn’t work. Check it or request a new one.");
        throw Error();
      }
      if (send && data.accepted) {
        setSent(true);
        setCode("");
        return setStatus("If your email is on the list, enter the code within 10 minutes.");
      }
      if (data.choices) {
        setOffer(data);
        return setStatus("Choose a profile. You can connect the two from the chat menu afterwards.");
      }
      if (!data.ok) throw Error();
      setStatus("Signed in. Opening the app…");
      window.location.assign(destination ?? data.next);
    } catch {
      if (choice) reset();
      setStatus(
        send
          ? "We couldn’t send a code. Please try again."
          : "We couldn’t sign you in. Please wait a minute and request a new code.",
      );
    } finally {
      setBusy(false);
    }
  }

  const webinar = <a href={webinarHref}>Join the public webinar →</a>;
  return (
    <main className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.brand}>
          <span aria-hidden="true">RB</span> BOOKER APP
        </div>
        {webinarFirst && <div className={styles.webinar}>{webinar}</div>}
        <h1>Sign in</h1>
        <div className={styles.step}>
          {offer ? (
            <div className={styles.options}>
              {offer.choices.map((choice, i) => (
                <button
                  autoFocus={i === 0}
                  key={choice}
                  disabled={busy}
                  data-profile={choice}
                  onClick={() => void submit(false, choice)}
                >
                  Open {profiles[choice]} profile
                </button>
              ))}
              <button className={styles.small} disabled={busy} onClick={reset}>
                Change email
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit(!sent);
              }}
            >
              {sent ? (
                <label>
                  Eight-digit code
                  <input
                    key="code"
                    id="one-code"
                    autoFocus
                    required
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{8}"
                    value={code}
                    readOnly={busy}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  />
                </label>
              ) : (
                <label>
                  Email address
                  <input
                    key="email"
                    id="one-email"
                    required
                    type="email"
                    autoComplete="email"
                    maxLength={320}
                    value={email}
                    readOnly={busy}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
              )}
              <button type="submit" disabled={busy || (sent && code.length !== 8)}>
                {sent ? "Sign in" : "Email me a code"}
              </button>
              <div className={styles.row}>
                {sent ? (
                  <>
                    <button
                      type="button"
                      className={styles.small}
                      disabled={busy}
                      onClick={() => void submit(true)}
                    >
                      Resend code
                    </button>
                    <button type="button" className={styles.small} disabled={busy} onClick={reset}>
                      Change email
                    </button>
                  </>
                ) : (
                  <span>We’ll email you an eight-digit code.</span>
                )}
              </div>
            </form>
          )}
          <div className={styles.status} role="status" aria-live="polite" aria-atomic="true">
            {status}
          </div>
        </div>
        <p>
          No email? Try another way below or write to{" "}
          <a href={`mailto:${CHAT_SUPPORT_EMAIL}`}>{CHAT_SUPPORT_EMAIL}</a>.
        </p>
        <nav aria-label="Other ways to sign in">
          <a href={passwordHref}>Use a password instead</a>
          <a href={scoutHref}>Sign in with ShortScout</a>
          {!webinarFirst && webinar}
        </nav>
      </div>
    </main>
  );
}
