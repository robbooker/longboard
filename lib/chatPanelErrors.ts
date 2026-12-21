// Crash containment (components/chat/PanelErrorBoundary.tsx): the parts with no React in them.

/** The test-only event that makes a named panel throw (see PanelErrorBoundary). */
export const PANEL_FAULT_EVENT = "chat-panel-fault";

/** "DM inbox" hits every panel of that name; "Message attachments@<id>" hits one of many. */
export function panelFaultMatches(target: string, name: string, detail?: string): boolean {
  return target === name || (detail !== undefined && target === `${name}@${detail}`);
}

const CHUNK_MESSAGE =
  /Loading (CSS )?chunk [^ ]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to load chunk/i;

/** A panel whose code could not be downloaded (bad connection, or a release landed mid-session). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === "ChunkLoadError" || (typeof message === "string" && CHUNK_MESSAGE.test(message));
}

type PanelErrorLog = (message: string, error: unknown, more: { panel: string; detail?: string; stack?: string | null }) => void;

const reported = new WeakSet<object>();

/**
 * Reports a panel's failure once: one console.error line that names the panel. The same error
 * object is never reported twice (React hands a boundary the same error again in development),
 * and reporting never throws.
 */
export function reportPanelError(
  panel: string,
  error: unknown,
  more: { detail?: string; stack?: string | null } = {},
  log: PanelErrorLog = (message, err, extra) => console.error(message, err, extra),
): boolean {
  try {
    if (error && typeof error === "object") {
      if (reported.has(error)) return false;
      reported.add(error);
    }
    log(`[chat-panel-error] ${panel}${more.detail ? ` (${more.detail})` : ""}`, error, { panel, ...more });
    return true;
  } catch {
    return false;
  }
}

/**
 * The Trading Desk's fallback. "This panel had a problem. Try again" reads as "the order failed,
 * send it again"; an order or locate already on its way may still have gone through.
 */
export const DESK_FALLBACK = {
  label: "The Trading Desk",
  note: "If you just placed an order or accepted a locate, it may have gone through. Check your open orders before placing it again.",
  retryLabel: "Reopen the desk",
} as const;

/** Quad and Six: reloading the page for one pane's sake costs the others what was typed in them. */
export const OTHER_PANES_RELOAD_NOTE = "Reloading clears anything typed in your other panes.";
