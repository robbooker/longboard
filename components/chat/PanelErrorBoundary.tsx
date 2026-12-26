"use client";
// Crash containment for the chat: one area that fails while drawing shows a small fallback in its
// own place and everything around it stays mounted (an open Trading Desk ticket keeps its values
// when the DM inbox, a card or another pane fails).
//
// - The fallback never does anything by itself: no timer, no retry, no request. "Try again"
//   remounts the children only when the member presses it; a failed download of a panel's code
//   (ChunkLoadError) offers "Reload" instead, because the failed download is remembered.
// - Each failure is reported once, with the panel's name, to the browser console (the chat has no
//   client error service; nothing is sent anywhere).
// - Nothing here changes what is drawn while nothing throws: the boundary adds no element.
import { Component, Fragment, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PANEL_FAULT_EVENT, isChunkLoadError, panelFaultMatches, reportPanelError } from "@/lib/chatPanelErrors";
import styles from "./PanelErrorBoundary.module.css";

export type PanelErrorBoundaryProps = {
  /** Which panel this is, for the report and for tests ("Trading Desk", "DM inbox"). */
  name: string;
  /** Which one of many (a message id), added to the report. */
  detail?: string;
  children: ReactNode;
  /** panel: fills its area. inline: one line inside a message. floating: a small corner notice. */
  variant?: "panel" | "inline" | "floating";
  /** What the line calls it: "This panel had a problem." */
  label?: string;
  /** A second sentence under the line (the Trading Desk: check your open orders first). */
  note?: string;
  /** The retry button's words when "Try again" would mislead ("Reopen the desk"). */
  retryLabel?: string;
  /** Said beside "Reload the page" where a reload costs something (other panes lose what was typed). */
  reloadNote?: string;
  /** Drawn above the line (a message's plain text when its card failed). */
  fallbackContent?: ReactNode;
  /** Also offers "Reload the page" beside the retry button (the room list, the top bar). */
  offerReload?: boolean;
  /** More buttons or links beside the retry button, for getting around while the panel is down. */
  fallbackActions?: ReactNode;
  /**
   * Wraps the fallback in the element the failed part was (a message's <article id>, the <nav>), so
   * the layout and anything that looks the element up still find it.
   */
  fallbackFrame?: (fallback: ReactNode) => ReactNode;
  /** Extra class for the fallback, so it can take the failed panel's place in a layout. */
  className?: string;
  /** Where the fallback is drawn when the children only draw through portals (the DM inbox). */
  fallbackHost?: Element | null;
  /** Shows a Close button (a panel the member must be able to leave). */
  onDismiss?: () => void;
  /**
   * When this changes after a failure is on screen, the children are mounted again (Booker Bot:
   * opened or closed). A change in the very render that failed does not count: no retry by itself.
   */
  resetKey?: unknown;
  /** Called once per failure, after the fallback is up. Must not start a request. */
  onError?: () => void;
};

type State = { error: unknown; failed: boolean; attempt: number; hidden: boolean };

// ---- Test-only fault switch -------------------------------------------------------------------
// Browser tests make a named panel throw: window.dispatchEvent(new CustomEvent(PANEL_FAULT_EVENT,
// { detail: "DM inbox" })). It exists only outside production builds AND only when the app runs on
// the test harness's synthetic Supabase key; both are fixed at build time, so a production build
// drops the probe and its listener entirely (the "Chat size budget" workflow fails a build whose
// files still carry the event's name; lib/__tests__/chatPanelErrorBoundary.test.ts has the rest).
/** The harness's synthetic key. Read with care: a test bundle may define no `process` at all. */
function onTestHarness(): boolean {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY === "test-anon";
  } catch {
    return false;
  }
}
function PanelFaultProbe({ name, detail }: { name: string; detail?: string }) {
  const [fault, setFault] = useState<string | null>(null);
  useEffect(() => {
    const onFault = (event: Event) => {
      const target = (event as CustomEvent<unknown>).detail;
      if (typeof target === "string" && panelFaultMatches(target, name, detail)) setFault(target);
    };
    window.addEventListener(PANEL_FAULT_EVENT, onFault);
    return () => window.removeEventListener(PANEL_FAULT_EVENT, onFault);
  }, [name, detail]);
  if (fault) throw new Error(`Test fault in ${fault}`);
  return null;
}

export default class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, State> {
  state: State = { error: null, failed: false, attempt: 0, hidden: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, failed: true, hidden: false };
  }

  private caught: unknown = null;

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // React hands a boundary the same error twice in development: one report, one onError.
    if (error !== null && error === this.caught) return;
    this.caught = error;
    reportPanelError(this.props.name, error, { detail: this.props.detail, stack: info?.componentStack });
    try {
      this.props.onError?.();
    } catch {}
  }

  componentDidUpdate(previous: PanelErrorBoundaryProps, previousState: State): void {
    // Only a failure that was already on screen: when the children fail in the same render that
    // changed resetKey (Booker Bot crashing as it opens), mounting them again would be an
    // automatic retry.
    if (this.state.failed && previousState.failed && previous.resetKey !== this.props.resetKey) this.retry();
  }

  retry = () => this.setState((state) => ({ error: null, failed: false, hidden: false, attempt: state.attempt + 1 }));
  reload = () => window.location.reload();
  hide = () => {
    this.setState({ hidden: true });
    this.props.onDismiss?.();
  };

  render() {
    const { name, detail, children, variant = "panel", label = "This panel", note, retryLabel = "Try again", reloadNote, fallbackContent, className, fallbackHost, onDismiss, offerReload, fallbackActions, fallbackFrame } = this.props;
    if (!this.state.failed) {
      return (
        <Fragment key={this.state.attempt}>
          {process.env.NODE_ENV !== "production" && onTestHarness() ? (
            <PanelFaultProbe name={name} detail={detail} />
          ) : null}
          {children}
        </Fragment>
      );
    }
    if (this.state.hidden) return null;
    const chunk = isChunkLoadError(this.state.error);
    const box = (
      <div
        className={className ? `${styles.fallback} ${className}` : styles.fallback}
        data-variant={variant}
        data-panel-error={name}
        data-panel-error-kind={chunk ? "load" : "render"}
        // One of many (a message, a card) is said politely: a fault shared by many rows must not
        // interrupt once per row. A whole panel still interrupts.
        role={variant === "inline" ? "status" : "alert"}
      >
        {fallbackContent}
        <p className={styles.line}>{chunk ? `${label} could not load.` : `${label} had a problem.`}</p>
        {note && <p className={styles.note}>{note}</p>}
        {chunk && reloadNote && <p className={styles.note}>{reloadNote}</p>}
        <span className={styles.actions}>
          {chunk ? (
            <button type="button" onClick={this.reload} data-panel-error-reload>
              Reload the page
            </button>
          ) : (
            <button type="button" onClick={this.retry} data-panel-error-retry>
              {retryLabel}
            </button>
          )}
          {!chunk && offerReload && (
            <button type="button" onClick={this.reload} data-panel-error-reload>
              Reload the page
            </button>
          )}
          {fallbackActions}
          {(onDismiss || variant === "floating") && (
            <button type="button" onClick={this.hide} data-panel-error-close>
              Close
            </button>
          )}
        </span>
      </div>
    );
    const fallback = fallbackFrame ? fallbackFrame(box) : box;
    if (fallbackHost === undefined) return fallback;
    return fallbackHost ? createPortal(fallback, fallbackHost) : null;
  }
}
