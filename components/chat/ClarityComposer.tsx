"use client";
import type { Ref } from "react";
import { ClarityDictate, type ClarityDictateHandle } from "./ClarityDictate";
import { ClarityReview } from "./ClarityReview";
import type { ClarityPayload, useClarity } from "./hooks/useClarity";
import styles from "./ClarityReview.module.css";

// Clarity ("Make clearer" for the Liz <-> Rob DM) as the DM screen uses it: the one public file of
// the Clarity area (docs/chat-area-walls.md). The DM screen takes the hook, the tools above its
// composer and the "My original" note from here, and never touches Clarity's stylesheet itself.
export { useClarity } from "./hooks/useClarity";
export { ClarityOriginalNote } from "./ClarityReview";
export type { ClarityDictateHandle } from "./ClarityDictate";

/**
 * What Clarity shows above the DM composer: the row of in-progress controls (dictation while it
 * records or transcribes, "Reviewing…" and "Cancel review"), an error line, and the review panel.
 * "Dictate" and "Make clearer" themselves start from the composer's + menu. Nothing here sends on
 * its own: `onSend` is called only from the review's two send buttons.
 */
export function ClarityComposerTools({
  clarity,
  conversationId,
  sending,
  dictation,
  onDictatingChange,
  onDictated,
  onError,
  onSend,
}: {
  clarity: ReturnType<typeof useClarity>;
  /** The open conversation, or null when there is none (the tools row is then left out). */
  conversationId: string | null;
  sending: boolean;
  dictation: Ref<ClarityDictateHandle>;
  onDictatingChange: (busy: boolean) => void;
  onDictated: (text: string) => void;
  onError: (message: string) => void;
  onSend: (body: string, payload: ClarityPayload | null) => void;
}) {
  return (
    <>
      {clarity.enabled && conversationId && (
        // Started from the + menu; only in-progress controls show here.
        <div className={styles.tools}>
          <ClarityDictate
            ref={dictation}
            onBusyChange={onDictatingChange}
            conversationId={conversationId}
            disabled={sending}
            onText={onDictated}
            onError={onError}
          />
          {clarity.busy && !clarity.review && (
            <span className={styles.status} role="status">
              Reviewing…
            </span>
          )}
          {clarity.busy && (
            <button type="button" className={styles.link} onClick={clarity.cancel}>
              Cancel review
            </button>
          )}
        </div>
      )}
      {clarity.error && <p className={styles.error}>{clarity.error}</p>}
      {clarity.review && (
        <ClarityReview
          review={clarity.review}
          busy={clarity.busy}
          sending={sending}
          onChange={clarity.setSuggestion}
          onRegenerate={() => void clarity.regenerate()}
          onUseOriginal={() => onSend(clarity.review!.draft.trim(), clarity.payload(false))}
          onSend={() => onSend(clarity.review!.suggestion.trim(), clarity.payload(true))}
          onCancel={clarity.cancel}
        />
      )}
    </>
  );
}
