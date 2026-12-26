"use client";
import type { SidebarSection } from "@/lib/chatSidebarOrder";
import { useEffect, useRef, useState } from "react";
import { takeSidebarArrangeFocus } from "./SidebarFold";
import styles from "./SidebarArrange.module.css";

export type ArrangeSection = { id: SidebarSection; label: string };

/**
 * #663: the "Arrange sidebar" panel at the top of the chat's left column. Each section has a Move up
 * and a Move down button (mouse, touch and keyboard all use the same buttons), and the list below
 * the panel moves as they are pressed. Nothing here changes what a person can see, only the order.
 */
export default function SidebarArrange({
  sections,
  custom,
  onMove,
  onReset,
  onDone,
}: {
  /** The sections on screen, in this person's order. */
  sections: ArrangeSection[];
  /** The order differs from the standard one. */
  custom: boolean;
  onMove: (section: SidebarSection, by: -1 | 1) => boolean;
  onReset: () => void;
  onDone: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [status, setStatus] = useState("");
  // The button to return the focus to once the list has been redrawn in its new order.
  const [refocus, setRefocus] = useState<{ key: string; turn: number } | null>(null);
  useEffect(() => {
    if (!takeSidebarArrangeFocus()) return;
    const node = panel.current;
    if (!node) return;
    node.scrollIntoView({ block: "start" });
    node.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!refocus) return;
    panel.current
      ?.querySelector<HTMLElement>(`[data-arrange-move="${refocus.key}"]`)
      ?.focus({ preventScroll: true });
  }, [refocus]);
  const move = (section: ArrangeSection, by: -1 | 1) => {
    const from = sections.findIndex((item) => item.id === section.id);
    if (!onMove(section.id, by)) return;
    setStatus(
      `${section.label} moved ${by < 0 ? "up" : "down"}. Now ${from + by + 1} of ${sections.length}.`,
    );
    setRefocus((last) => ({ key: `${section.id}:${by < 0 ? "up" : "down"}`, turn: (last?.turn ?? 0) + 1 }));
  };
  return (
    <section
      ref={panel}
      className={styles.arrange}
      aria-labelledby="chat-sidebar-arrange-title"
      data-sidebar-arrange
    >
      <h2 id="chat-sidebar-arrange-title" tabIndex={-1}>
        Arrange sidebar
      </h2>
      <p>Move a section up or down. The order is yours alone, on this device.</p>
      <ol>
        {sections.map((section, index) => {
          const first = index === 0,
            last = index === sections.length - 1;
          return (
            <li key={section.id} data-arrange-section={section.id}>
              <span className={styles.label}>{section.label}</span>
              {/* aria-disabled, not disabled: the button keeps the focus when its section reaches an end. */}
              <button
                type="button"
                aria-label={`Move ${section.label} up`}
                title="Move up"
                aria-disabled={first || undefined}
                data-arrange-move={`${section.id}:up`}
                onClick={() => !first && move(section, -1)}
              >
                <Arrow up />
              </button>
              <button
                type="button"
                aria-label={`Move ${section.label} down`}
                title="Move down"
                aria-disabled={last || undefined}
                data-arrange-move={`${section.id}:down`}
                onClick={() => !last && move(section, 1)}
              >
                <Arrow />
              </button>
            </li>
          );
        })}
      </ol>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.reset}
          aria-disabled={!custom || undefined}
          data-arrange-reset
          onClick={() => {
            if (!custom) return;
            onReset();
            setStatus("Back to the standard order.");
          }}
        >
          Back to the standard order
        </button>
        <button type="button" className={styles.done} data-arrange-done onClick={onDone}>
          Done
        </button>
      </div>
      <p className={styles.srOnly} role="status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}

function Arrow({ up = false }: { up?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path
        d={up ? "M3 8.5 7 4.5l4 4" : "M3 5.5 7 9.5l4-4"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The small row at the foot of the list that opens the panel. */
export function ArrangeButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={styles.open}
      aria-expanded={open}
      data-sidebar-arrange-open
      onClick={onToggle}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
        <path
          d="M4 2.5v9M4 2.5 2 4.5M4 2.5l2 2M10 11.5v-9M10 11.5l-2-2M10 11.5l2-2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Arrange sidebar
    </button>
  );
}
