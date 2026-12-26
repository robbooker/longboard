"use client";

import { useEffect } from "react";
import styles from "./designVote.module.css";

// A picture at full size, over the page. With more than one picture it has Previous and Next (and
// the arrow keys). Escape or Close shuts it. `label` is shown only when the caller passes one, and
// the voting screen never does: a design has no name while a vote is being cast.

export type LightboxItem = { image: string; label?: string; note?: string };

export default function Lightbox({ items, index, onIndex, onClose }: { items: LightboxItem[]; index: number; onIndex: (index: number) => void; onClose: () => void }) {
  const many = items.length > 1;
  const item = items[index];
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (many && event.key === "ArrowLeft") onIndex((index - 1 + items.length) % items.length);
      if (many && event.key === "ArrowRight") onIndex((index + 1) % items.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, many, onClose, onIndex]);
  if (!item) return null;
  return (
    <div className={styles.zoom} role="dialog" aria-modal="true" aria-label={item.label ? `${item.label}, enlarged` : "Enlarged design"} data-zoom>
      <div className={styles.zoomBar}>
        {many && (
          <button type="button" className={styles.quiet} onClick={() => onIndex((index - 1 + items.length) % items.length)} data-zoom-previous>
            Previous
          </button>
        )}
        <span className={styles.zoomLabel} data-zoom-label>
          {item.label ?? ""}
          {item.note ? ` (${item.note})` : ""}
          {many ? `${item.label || item.note ? ", " : ""}${index + 1} of ${items.length}` : ""}
        </span>
        {many && (
          <button type="button" className={styles.quiet} onClick={() => onIndex((index + 1) % items.length)} data-zoom-next>
            Next
          </button>
        )}
        <button type="button" className={styles.choose} onClick={onClose} autoFocus data-zoom-close>
          Close
        </button>
      </div>
      <div className={styles.zoomScroll} onClick={onClose}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a fixed picture from public/design-vote */}
        <img src={item.image} alt={item.label ? `${item.label}, enlarged` : "Enlarged design"} />
      </div>
    </div>
  );
}
