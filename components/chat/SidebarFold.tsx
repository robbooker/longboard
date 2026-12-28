"use client";
import {
  foldAllSidebarGroups,
  foldedSidebarGroups,
  openAllSidebarGroups,
  parseSidebarFoldChoices,
  setSidebarFoldChoice,
  sidebarFoldChoiceKey,
  sidebarFoldKey,
  type SidebarFoldGroup,
} from "@/lib/chatSidebarFold";
import { moveSidebarSection, parseSidebarOrder, sidebarOrderKey, type SidebarSection } from "@/lib/chatSidebarOrder";
import { useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import ChatIcon from "./ChatIcon";
import styles from "./SidebarFold.module.css";

// D-324: one small device store for the sidebar's folded groups. The room list, the Pinned section
// and the DM list each read it, so a fold in one place shows everywhere at once (and in other tabs
// through the storage event). #663: it also holds the person's own order of the sections.
// The server and the first client render see no saved choices; React then re-renders with them, so
// there is no hydration mismatch.
const STORE_PREFIX = "longboard-chat-sidebar-";
// The browser tests written before #663 run with every group open until someone folds it.
const START_OPEN = process.env.NEXT_PUBLIC_CHAT_SIDEBAR_START === "open";
const listeners = new Set<() => void>();
// Kept in memory as well, so a fold still works for this visit when storage is blocked.
const memory = new Map<string, string>();
// #663: groups that held the room, page or app on screen at some point in this visit. They stay
// open until the page reloads, so moving to another room never closes a list under the pointer.
const kept = new Map<string, Set<SidebarFoldGroup>>();

function read(key: string) {
  if (memory.has(key)) return memory.get(key) ?? "";
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    /* Storage can be disabled; the in-memory copy stands in. */
    return "";
  }
}

function write(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
    memory.delete(key);
  } catch {
    /* Not saved on this device; it still holds until the page reloads. */
    memory.set(key, value);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(STORE_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const serverSnapshot = () => "";
const serverFolds = () => "\n\n";

/**
 * This person's folded groups on this device, and a setter. `current` is the group holding what is
 * on screen (if the caller draws that group): it shows open unless the person folded it themselves.
 */
export function useSidebarFolds(memberId: string | null | undefined, current?: SidebarFoldGroup | null) {
  const key = sidebarFoldChoiceKey(memberId),
    legacyKey = sidebarFoldKey(memberId);
  // One line each (JSON holds no line breaks): the saved choices, the pre-#663 folds, this visit's kept groups.
  const raw = useSyncExternalStore(
    subscribe,
    () => `${read(key)}\n${read(legacyKey)}\n${[...(kept.get(key) ?? [])].join(",")}`,
    serverFolds,
  );
  const folded = useMemo(() => {
    const [value, legacy, stay] = raw.split("\n");
    const keepOpen = (stay ? stay.split(",") : []) as SidebarFoldGroup[];
    return foldedSidebarGroups(parseSidebarFoldChoices(value, legacy), current ? [...keepOpen, current] : keepOpen, START_OPEN);
  }, [raw, current]);
  useEffect(() => {
    if (!current) return;
    const groups = kept.get(key) ?? new Set<SidebarFoldGroup>();
    if (groups.has(current)) return;
    kept.set(key, groups.add(current));
    for (const listener of listeners) listener();
  }, [key, current]);
  const setFolded = useCallback(
    (group: SidebarFoldGroup, value: boolean) =>
      write(key, setSidebarFoldChoice(parseSidebarFoldChoices(read(key), read(legacyKey)), group, value)),
    [key, legacyKey],
  );
  const setAllFolded = useCallback(
    (groups: readonly SidebarFoldGroup[], collapse: boolean) => {
      const choices = parseSidebarFoldChoices(read(key), read(legacyKey));
      if (collapse) {
        const stay = kept.get(key);
        for (const group of groups) stay?.delete(group);
      }
      write(key, collapse ? foldAllSidebarGroups(choices, groups) : openAllSidebarGroups(choices, groups));
    },
    [key, legacyKey],
  );
  return { folded, setFolded, setAllFolded };
}

/** #663: this person's own order of the sidebar's sections on this device (empty: the standard order). */
export function useSidebarOrder(memberId: string | null | undefined) {
  const key = sidebarOrderKey(memberId);
  const raw = useSyncExternalStore(subscribe, () => read(key), serverSnapshot);
  const saved = useMemo(() => parseSidebarOrder(raw), [raw]);
  /** Moves a section one place among those on screen; false when it is already at that end. */
  const move = useCallback(
    (section: SidebarSection, by: -1 | 1, present: readonly SidebarSection[]) => {
      const next = moveSidebarSection(parseSidebarOrder(read(key)), present, section, by);
      if (next === null) return false;
      write(key, next);
      return true;
    },
    [key],
  );
  const reset = useCallback(() => write(key, ""), [key]);
  return { saved, move, reset };
}

/**
 * A sidebar group heading that folds its group: a button with aria-expanded and a leading arrow.
 * Folded, it also shows the group's unread total and an @ mark for an unread mention inside.
 * The mark is drawn (no text), so the heading's text stays just its name.
 */
export function FoldHeading({
  tourLive,
  group,
  label,
  folded,
  onToggle,
  unread = 0,
  mention = false,
  locked = false,
  current = false,
  controls,
  children,
}: {
  tourLive?: string;
  group: SidebarFoldGroup;
  label: string;
  folded: boolean;
  onToggle: (folded: boolean) => void;
  unread?: number;
  mention?: boolean;
  /** #546 round 3: unowned sold product — shows a lock icon beside the product name. */
  locked?: boolean;
  /** #663: the group holds the room, page or app on screen; a folded heading is marked so it can be found. */
  current?: boolean;
  /** The id of the element holding the group's rows, when there is a single one. */
  controls?: string;
  /** Anything that always shows beside the name (the DM heading's own total). */
  children?: ReactNode;
}) {
  const showTotals = folded && (unread > 0 || mention);
  return (
    <button
      type="button"
      className={styles.fold}
      data-tour={tourLive ? "live" : undefined}
      data-tour-label={tourLive}
      data-sidebar-fold={group}
      data-locked={locked ? "true" : undefined}
      data-fold-current={folded && current ? "true" : undefined}
      aria-expanded={!folded}
      aria-controls={controls}
      onClick={() => onToggle(!folded)}
    >
      <svg
        className={styles.mark}
        width="12"
        height="12"
        viewBox="0 0 12 12"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d={folded ? "M4 2l4 4-4 4" : "M2 4l4 4 4-4"}
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span className={styles.name}>{label}</span>
      {locked && (
        <>
          <span className={styles.lock} aria-hidden="true">
            <ChatIcon name="lock" size={12} />
          </span>
          <span className={styles.srOnly}>, locked</span>
        </>
      )}
      {folded && current && <span className={styles.srOnly}>, holds the page you are on</span>}
      {children}
      {showTotals && mention && (
        <span className={styles.mention} data-fold-mention="true" title="Unread mention">
          @<span className={styles.srOnly}> unread mention</span>
        </span>
      )}
      {showTotals && unread > 0 && (
        <span className={styles.total} data-fold-unread={unread}>
          {unread > 99 ? "99+" : unread}
          <span className={styles.srOnly}> unread</span>
        </span>
      )}
    </button>
  );
}

// #663: whether the "Arrange sidebar" panel is open. Shared by every copy of the room list on the
// page (a kept room has its own), and it survives moving to another room.
let arranging = false;
// Set when the panel was just asked for, so the first panel to draw takes the focus once.
let arrangeFocus = false;
const arrangingSnapshot = () => arranging;
const arrangingServer = () => false;

export function setSidebarArranging(open: boolean) {
  if (open && arranging) {
    // Asked for again while it is open (the ••• menu): no panel will draw anew to take the focus, so
    // go to the one on screen now and leave nothing pending for a later room switch.
    arrangeFocus = false;
    const panel = [...document.querySelectorAll<HTMLElement>("[data-sidebar-arrange]")].find((node) => node.checkVisibility?.() ?? true);
    panel?.scrollIntoView({ block: "start" });
    panel?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    return;
  }
  arranging = open;
  arrangeFocus = open;
  // No panel may draw at all (a list with a single section): the request does not wait for one.
  if (open) setTimeout(() => (arrangeFocus = false), 1500);
  for (const listener of listeners) listener();
}

/** True once, right after the panel was opened: the panel that draws first moves the focus to itself. */
export function takeSidebarArrangeFocus() {
  const take = arrangeFocus;
  arrangeFocus = false;
  return take;
}

export function useSidebarArranging() {
  return useSyncExternalStore(subscribe, arrangingSnapshot, arrangingServer);
}
