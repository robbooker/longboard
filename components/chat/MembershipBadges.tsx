"use client";
import { useEffect, useRef, useState } from "react";
import { memberBadges, type MemberBadge } from "@/lib/chatMemberships";
import styles from "./MembershipBadges.module.css";

export const drawings = {
  club: {
    name: "Booker Stock Club",
    meaning: "A member of the Booker Stock Club.",
    art: (
      <>
        <circle cx="24" cy="24" r="21" fill="#8c1d2f" stroke="#5e0f1d" strokeWidth="3" />
        <g fill="#fff3e6">
          <path d="M14 23h1.6v13H14zM23.2 17h1.6v15h-1.6zM32.4 10h1.6v16h-1.6z" />
          <rect x="11.5" y="26" width="6.6" height="7.5" rx="1" />
          <rect x="20.7" y="19.5" width="6.6" height="9.5" rx="1" />
          <rect x="29.9" y="12.5" width="6.6" height="10.5" rx="1" />
        </g>
      </>
    ),
  },
  inner: {
    name: "BSC Inner Circle",
    meaning: "A Stock Club member with the Inner Circle upgrade.",
    art: (
      <>
        <circle cx="24" cy="24" r="21" fill="#8c1d2f" stroke="#e9b949" strokeWidth="4" />
        <circle cx="24" cy="24" r="12.5" fill="none" stroke="#e9b949" strokeWidth="3" />
        <circle cx="24" cy="24" r="5.5" fill="#e9b949" />
      </>
    ),
  },
  ic: {
    name: "IC Short Sellers",
    meaning: "One of the IC Short Sellers.",
    art: (
      <>
        <path
          d="M6 5h36a2.5 2.5 0 0 1 2.3 3.6L26.3 44a2.6 2.6 0 0 1-4.6 0L3.7 8.6A2.5 2.5 0 0 1 6 5z"
          fill="#27343c"
          stroke="#8fa3ae"
          strokeWidth="2.5"
        />
        <path d="M20.5 11h7v11h6L24 34l-9.5-12h6z" fill="#ff9d80" />
      </>
    ),
  },
  mastermind: {
    name: "ShortScout Mastermind",
    meaning: "A member of the ShortScout Mastermind.",
    art: (
      <>
        <path
          d="M24 2.5 42.6 13v22L24 45.500 5.400 35V13z"
          fill="#7a2358"
          stroke="#4b1035"
          strokeWidth="3"
          strokeLinejoin="round"
        />
        <g fill="none" stroke="#fff3e6" strokeWidth="3">
          <circle cx="24" cy="24" r="9.5" />
          <path d="M24 9v9M24 30v9M9 24h9M30 24h9" />
        </g>
      </>
    ),
  },
  boardroom: {
    name: "Longboard Boardroom",
    meaning: "A member of the Longboard Boardroom.",
    art: (
      <>
        <rect
          x="3.500"
          y="3.500"
          width="41"
          height="41"
          rx="11"
          fill="#0d6273"
          stroke="#06414d"
          strokeWidth="3"
        />
        <path
          d="M24 6.500c5.500 6 7 12 7 18s-1.500 11.500-4 16h-6c-2.500-4.500-4-10-4-16s1.500-12 7-18z"
          fill="#fff3e6"
        />
        <path d="M24 8v33" stroke="#e2703a" strokeWidth="2.600" />
        <path d="M5 34c4-4 7.500-4 11 0s8 4 12 0 8-4 15 0v3a7 7 0 0 1-7 6H12a7 7 0 0 1-7-6z" fill="#7fd0d6" />
      </>
    ),
  },
  rockwell: {
    name: "Rockwell",
    meaning: "A Rockwell member.",
    art: (
      <>
        <path
          d="M15 3.500h18L44.500 15v18L33 44.500H15L3.500 33V15z"
          fill="#b0630c"
          stroke="#743e02"
          strokeWidth="3"
          strokeLinejoin="round"
        />
        <path
          d="M14 11h4.500v4h3.300v-4h4.400v4h3.300v-4H34v9l-3.500 3v8l4 3v4h-21v-4l4-3v-8L14 20z"
          fill="#fff3e6"
        />
      </>
    ),
  },
  founding: {
    name: "Founding Member",
    meaning: "Joined the Stock Club in 2026, its first year.",
    art: (
      <>
        <path
          d="M24.0 1.5L28.8 6.1L35.3 4.5L37.1 10.9L43.5 12.8L41.9 19.2L46.5 24.0L41.9 28.8L43.5 35.3L37.1 37.1L35.3 43.5L28.8 41.9L24.0 46.5L19.2 41.9L12.8 43.5L10.9 37.1L4.5 35.3L6.1 28.8L1.5 24.0L6.1 19.2L4.5 12.7L10.9 10.9L12.7 4.5L19.2 6.1z"
          fill="#e9b949"
          stroke="#9a6c0c"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx="24" cy="24" r="13.500" fill="#fff3d2" />
        <path
          d="m24 13.500 3.100 6.700 7.300.9-5.400 5 1.400 7.200-6.400-3.600-6.400 3.600 1.400-7.200-5.400-5 7.300-.9z"
          fill="#9a6c0c"
        />
      </>
    ),
  },
  triple: {
    name: "Triple Threat",
    meaning: "Belongs to three or more groups.",
    art: (
      <>
        <path
          d="M24 3 45 24 24 45 3 24z"
          fill="#1f3f8f"
          stroke="#102456"
          strokeWidth="3"
          strokeLinejoin="round"
        />
        <g fill="#fff3e6">
          <path d="m24 9.500 6 6-6 6-6-6zM15.500 20l6 6-6 6-6-6zM32.500 20l6 6-6 6-6-6z" />
        </g>
      </>
    ),
  },
};
function Pin({ badge, size }: { badge: MemberBadge; size: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 48 48">
      {drawings[badge].art}
    </svg>
  );
}

function celebrate(host: HTMLElement, owner: string, badge: MemberBadge, reduced: boolean) {
  try {
    const key = "chat.seenBadges";
    const id = owner + "/" + badge;
    const seen = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(seen) || seen.includes(id)) return;
    localStorage.setItem(key, JSON.stringify([...seen, id]));
  } catch {
    return;
  }
  if (reduced) return;
  for (let i = 0; i < 18; i++) {
    const spark = document.createElement("i");
    host.append(spark);
    const angle = i * 20;
    const animation = spark.animate([
      { transform: `rotate(${angle}deg) translateY(45px)`, opacity: 1 },
      { transform: `rotate(${angle}deg) translateY(${88 + i % 3 * 12}px) scale(.2)`, opacity: 0 },
    ], { duration: 650, easing: "ease-out" });
    animation.onfinish = () => spark.remove();
  }
}

export function SpinningPin({ badge, ownerId }: { badge: MemberBadge; ownerId?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof import("./badgeScene").createBadgeScene> | null>(null);
  useEffect(() => {
    function dispose() {
      scene.current?.dispose();
      scene.current = null;
    }
    const el = host.current!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let active = true;
    async function update() {
      if (motion.matches) {
        dispose();
        return;
      }
      try {
        const { createBadgeScene } = await import("./badgeScene");
        if (!active || motion.matches) return;
        scene.current ??= createBadgeScene(el);
        scene.current.show(el.querySelector("svg")!, drawings[badge].name);
      } catch {
        dispose();
      }
    }
    void update();
    motion.addEventListener("change", update);
    const frame = requestAnimationFrame(() => {
      if (ownerId) celebrate(el, ownerId, badge, motion.matches);
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", update);
      el.querySelectorAll("i").forEach(spark => spark.remove());
    };
  }, [badge, ownerId]);
  useEffect(() => () => {
    scene.current?.dispose();
    scene.current = null;
  }, []);
  return <div className={styles.pin} ref={host}><Pin badge={badge} size={160} /></div>;
}

export function BotBadge({ memberships }: { memberships?: unknown }) {
  return Array.isArray(memberships) && memberships.includes("bot") ? (
    <span className={styles.badges}>
      <span className={styles.badge} data-membership="bot" title="Bot account" aria-label="Bot account">
        bot
      </span>
    </span>
  ) : null;
}

export default function MembershipBadges({ name, memberships, ownerId }: { name: string; memberships?: unknown; ownerId?: string }) {
  const [selected, setSelected] = useState<MemberBadge | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  const badges = memberBadges(memberships);
  const top = badges[0];
  if (!top) return <BotBadge memberships={memberships} />;
  const active = selected && badges.includes(selected) ? selected : top;
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={styles.trigger}
        data-membership={top}
        aria-haspopup="dialog"
        aria-label={name + ": " + drawings[top].name}
        onPointerDown={(e) => {
          moved.current = false;
          start.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const p = start.current;
          if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) moved.current = true;
        }}
        onPointerCancel={() => {
          moved.current = true;
          start.current = null;
        }}
        onPointerUp={() => {
          start.current = null;
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (!e.detail || !moved.current) {
            trigger.current?.focus({ preventScroll: true });
            setSelected(top);
          }
        }}
      >
        <Pin badge={top} size={19} />
      </button>
      {selected && (
        <dialog
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          className={styles.card}
          aria-label={name + "’s badges"}
          data-member-badges=""
          onKeyDown={(e) => e.stopPropagation()}
          onCancel={(e) => e.stopPropagation()}
          onClose={() => {
            setSelected(null);
            trigger.current?.focus({ preventScroll: true });
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <div>
            <button
              type="button"
              className={styles.close}
              aria-label="Close badges"
              onClick={(e) => e.currentTarget.closest("dialog")?.close()}
            >
              ×
            </button>
            <SpinningPin badge={active} ownerId={ownerId} />
            <div aria-live="polite">
              <h3>{drawings[active].name}</h3>
              <p>{drawings[active].meaning}</p>
            </div>
            <div className={styles.set}>
              {badges.map((key) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={key === active}
                  aria-label={drawings[key].name}
                  title={drawings[key].name}
                  onClick={() => setSelected(key)}
                >
                  <Pin badge={key} size={32} />
                </button>
              ))}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
