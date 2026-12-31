"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  captureFirstTouch,
  resolveSubmitTracking,
  type TrackingPayload,
} from "@/lib/webinar/firstTouch";
import { TIME_TBA_LABEL, type WebinarConfig } from "@/lib/webinar/secondPaycheck";
import WebinarCalendarButtons from "./WebinarCalendarButtons";
import styles from "./WebinarLanding.module.css";

const SIMPLE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CONTROL_OR_LINE_BREAK_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const ALLOWED_FIRST_NAME_RE = /^[\p{L}\p{M} .'\u2019-]+$/u;
const HAS_LETTER_RE = /\p{L}/u;
const URL_LIKE_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b)/i;
const MAX_FIRST_NAME = 60;

type ErrorField = "firstName" | "email" | "form" | null;

type SuccessState = {
  firstName: string;
  emailed: boolean;
  watchPath: string;
};

function normalizeClientFirstName(value: string): string | null {
  if (CONTROL_OR_LINE_BREAK_RE.test(value)) return null;
  for (const ch of Array.from(value)) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp >= 0xd800 && cp <= 0xdfff) return null;
  }
  const normalized = value.trim().replace(/ +/g, " ");
  const len = Array.from(normalized).length;
  if (len < 1 || len > MAX_FIRST_NAME) return null;
  if (!ALLOWED_FIRST_NAME_RE.test(normalized)) return null;
  if (!HAS_LETTER_RE.test(normalized)) return null;
  if (URL_LIKE_RE.test(normalized)) return null;
  return normalized;
}

function readTracking(webinarSlug: string): TrackingPayload {
  if (typeof window === "undefined") return {};
  const referrer = typeof document !== "undefined" ? document.referrer : null;
  return resolveSubmitTracking(webinarSlug, window.location.search, referrer);
}

export default function WebinarRegistrationForm({ config, onDemand = false, limitedTime = true }: { config: WebinarConfig; onDemand?: boolean; limitedTime?: boolean }) {
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [wbHp, setWbHp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<ErrorField>(null);
  const [success, setSuccess] = useState<SuccessState | null>(null);

  const submittingRef = useRef(false);
  const firstNameRef = useRef<HTMLInputElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);

  const timeDisplay = config.timeLabel ?? TIME_TBA_LABEL;
  // After the premiere starts: "When: Watch now" and "Available: Through January 2" (no premiere date).
  const whenRows = onDemand ? (
    <>
      <div className={styles.detailRow}>
        <dt>When:</dt>
        <dd>Watch now</dd>
      </div>
      {config.availableThroughLabel ? (
        <div className={styles.detailRow}>
          <dt>Available:</dt>
          <dd>Through {config.availableThroughLabel}</dd>
        </div>
      ) : null}
    </>
  ) : (
    <>
      <div className={styles.detailRow}>
        <dt>Date:</dt>
        <dd>{config.dateLabel}</dd>
      </div>
      <div className={styles.detailRow}>
        <dt>Time:</dt>
        <dd>{timeDisplay}</dd>
      </div>
    </>
  );
  const errorId = "webinar-form-error";

  const focusField = (field: ErrorField) => {
    if (field === "firstName") firstNameRef.current?.focus();
    else if (field === "email") emailRef.current?.focus();
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const referrer = typeof document !== "undefined" ? document.referrer : null;
    captureFirstTouch(config.slug, window.location.search, referrer);
  }, [config.slug]);

  useEffect(() => {
    if (success && confirmRef.current) {
      confirmRef.current.focus();
    }
  }, [success]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const normalizedName = normalizeClientFirstName(firstName);
    const trimmedEmail = email.trim();

    if (!normalizedName) {
      setError("Please enter your first name.");
      setErrorField("firstName");
      focusField("firstName");
      return;
    }
    if (!trimmedEmail || trimmedEmail.length > 320 || !SIMPLE_EMAIL_RE.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      setErrorField("email");
      focusField("email");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setErrorField(null);

    try {
      const response = await fetch("/api/webinar/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: normalizedName,
          email: trimmedEmail,
          wb_hp: wbHp,
          ...readTracking(config.slug),
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            emailed?: boolean;
            watchPath?: string;
            onDemand?: boolean;
            error?: string;
            message?: string;
          }
        | null;

      if (response.ok && body?.ok) {
        // Report the sign-up to this webinar's Google tag and Meta Pixel (no name or email is sent).
        if (config.googleTagId) {
          const w = window as unknown as { gtag?: (...args: unknown[]) => void };
          w.gtag?.("event", "sign_up", { send_to: config.googleTagId, method: "webinar" });
        }
        if (config.metaPixelId) {
          const w = window as unknown as { fbq?: (...args: unknown[]) => void };
          w.fbq?.("track", "CompleteRegistration", { content_name: config.slug });
        }

        const watchPath =
          typeof body.watchPath === "string" && body.watchPath.startsWith("/")
            ? body.watchPath
            : config.watchPath;

        if (body.onDemand) {
          window.location.assign(watchPath);
          return;
        }

        setSuccess({
          firstName: normalizedName,
          emailed: Boolean(body.emailed),
          watchPath,
        });
        return;
      }

      if (response.status === 429) {
        setError("Too many tries. Please wait a minute and try again.");
        setErrorField("form");
      } else if (body?.error === "invalid_email") {
        setError("Please enter a valid email address.");
        setErrorField("email");
        focusField("email");
      } else if (body?.error === "invalid_first_name") {
        setError(typeof body.message === "string" && body.message ? body.message : "Please enter your first name.");
        setErrorField("firstName");
        focusField("firstName");
      } else if (response.status === 409 || response.status === 410) {
        setError(typeof body?.message === "string" && body.message ? body.message : "Registration is closed.");
        setErrorField("form");
      } else {
        setError("Something went wrong. Please try again.");
        setErrorField("form");
      }
    } catch {
      setError("Something went wrong. Please try again.");
      setErrorField("form");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (success) {
    return (
      <div id="register" className={styles.registerBox} aria-live="polite">
        <div ref={confirmRef} tabIndex={-1} className={styles.confirmBox}>
          <p className={styles.confirmTitle}>You&apos;re in, {success.firstName}.</p>
          <p className={styles.confirmMessage}>
            {success.emailed ? "We sent the details to your email." : "Your seat is saved."}
          </p>
          <dl className={styles.confirmDetails}>
            {whenRows}
          </dl>
          <a href={success.watchPath} className={styles.watchPageLink}>
            Go to your briefing page
          </a>
          {onDemand ? null : <WebinarCalendarButtons config={config} variant="light" />}
        </div>
      </div>
    );
  }

  const nameDescribedBy = error && (errorField === "firstName" || errorField === "form") ? errorId : undefined;
  const emailDescribedBy = error && (errorField === "email" || errorField === "form") ? errorId : undefined;

  return (
    <div id="register" className={styles.registerBox}>
      <p className={styles.registerTitle}>{onDemand ? "Watch it free" : "Reserve your free seat"}</p>
      <dl className={styles.detailsList}>
        {whenRows}
        <div className={styles.detailRow}>
          <dt>Cost:</dt>
          <dd>Free</dd>
        </div>
      </dl>

      {!config.registrationOpen ? (
        <p className={styles.closedMessage} role="status">
          Registration is closed.
        </p>
      ) : (
        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="webinar-first-name">
              First Name
            </label>
            <input
              ref={firstNameRef}
              id="webinar-first-name"
              name="firstName"
              type="text"
              autoComplete="given-name"
              maxLength={MAX_FIRST_NAME}
              required
              className={styles.input}
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              aria-invalid={errorField === "firstName" ? true : undefined}
              aria-describedby={nameDescribedBy}
            />
          </div>

          <div className={styles.field}>
            <label className={styles.label} htmlFor="webinar-email">
              Email Address
            </label>
            <input
              ref={emailRef}
              id="webinar-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={errorField === "email" ? true : undefined}
              aria-describedby={emailDescribedBy}
            />
          </div>

          <div className={styles.honeypot} aria-hidden="true">
            <input
              id="wb_hp"
              name="wb_hp"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={wbHp}
              onChange={(e) => setWbHp(e.target.value)}
            />
          </div>

          <button type="submit" className={styles.submitButton} disabled={submitting}>
            {onDemand ? (submitting ? "Getting your access…" : "Get instant access →") : submitting ? "Reserving your seat…" : "Reserve my seat for Friday →"}
          </button>

          {limitedTime && (
            <p className={styles.formNote}>
              <em>Available for a limited time only.</em>
            </p>
          )}
          <p className={styles.trustLine}>Free. No credit card needed.</p>

          <div className={styles.liveRegion} aria-live="polite">
            {error && (
              <p id={errorId} className={styles.error}>
                {error}
              </p>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
