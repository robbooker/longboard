"use client";
// #669 Tag Notifications: the one owner of the count at the start of the browser tab's title and
// of the red dot on the tab's icon. The rules are lib/chatTabCount.ts. It draws nothing.
//  - Mounted once per page: in the single chat (beside the pop-up alerts) and in a Dual, Quad or
//    Six view. Not in a pop-out window, a pane, or the Studio's watch page: those tabs keep their
//    plain title.
//  - While the tab is shown it makes no request of its own for the numbers: unread DMs are the
//    Unread DMs button's number, Go Live alerts are the ones on screen, tags come from the bell's
//    read the page already makes. While the tab is hidden the page reads nothing, so this asks for
//    the bell's numbers about once a minute (lib/chatHiddenBell.ts) and counts from those.
//  - Pages set their own titles (the open room, a DM, Booker Tube, the app's page metadata). This
//    puts the count in front of whatever the title is and puts it back when the title changes; the
//    places that set a title ask for the page's own title (tabBaseTitle), so nobody fights over it.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { emptyChatActivity } from "@/lib/chatActivity";
import { readGoLiveShowing, subscribeGoLiveShowing } from "@/lib/chatGoLiveAlerts";
import { HIDDEN_BELL_TEST_KEY, HiddenBellTimer, hiddenBellConfig } from "@/lib/chatHiddenBell";
import { TAB_DOT, dottedSvgIcon, hiddenUnreadDms, tabTitle, tabWaitingCount, tagListIsBehind, tagsSinceList, unseenPersonalTags } from "@/lib/chatTabCount";
import { readUnreadDms, subscribeUnreadDms } from "@/lib/chatUnreadDms";
import { useSharedChatActivity } from "./ChatActivityContext";
import PanelErrorBoundary from "./PanelErrorBoundary";

const none = () => 0;
const notHidden = () => false;
const readHidden_ = () => document.hidden;
const subscribeHidden = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
/** After the tab is shown, the bell's DM number stands in this long at most for the button's. */
const BELL_DMS_LINGER_MS = 8000;

// The pop-up alerts ask for a fresh list 2 to 12 seconds after a new room alert. Where they are on
// the page this waits longer, so their read serves both and this one is not made at all.
const LIST_DELAY_MS = { own: [2000, 12000], after: [15000, 25000] } as const;

const ICON_LINKS = 'link[rel~="icon"]';
const dotted = new Map<string, Promise<string | null>>();

/** The icon at this address with the red dot on it, as a data: address; null when it cannot be made. */
function dottedIcon(href: string, type: string): Promise<string | null> {
  let made = dotted.get(href);
  if (!made) {
    made = (/svg/i.test(type) || /\.svg(?:$|[?#])/i.test(href) ? dottedFromSvg(href) : dottedFromPicture(href)).catch(() => null);
    dotted.set(href, made);
  }
  return made;
}

async function dottedFromSvg(href: string): Promise<string | null> {
  // The app's own icon file, which the browser already has; not an API read.
  const response = await fetch(href, { cache: "force-cache" });
  if (!response.ok) return null;
  const svg = await response.text();
  return svg.includes("<svg") ? dottedSvgIcon(svg) : null;
}

function dottedFromPicture(href: string): Promise<string | null> {
  return new Promise((resolve) => {
    const picture = new Image();
    picture.onerror = () => resolve(null);
    picture.onload = () => {
      try {
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const pen = canvas.getContext("2d");
        if (!pen) return resolve(null);
        pen.drawImage(picture, 0, 0, size, size);
        pen.beginPath();
        pen.arc(size * 0.735, size * 0.265, size * 0.22, 0, Math.PI * 2);
        pen.fillStyle = TAB_DOT.fill;
        pen.fill();
        pen.lineWidth = size * 0.0625;
        pen.strokeStyle = TAB_DOT.ring;
        pen.stroke();
        resolve(canvas.toDataURL("image/png"));
      } catch {
        // A picture from another site cannot be read back; the title's count still shows.
        resolve(null);
      }
    };
    picture.src = href;
  });
}

const FALLBACK_ICON = "/icon.svg";
const OWN_LEAVES_MS = 1500;
let ownLeaving: number | undefined;

function restoreIcons() {
  for (const link of document.querySelectorAll<HTMLLinkElement>(`${ICON_LINKS}[data-tab-count-icon]`)) {
    const { tabCountIcon: href, tabCountType: type } = link.dataset;
    delete link.dataset.tabCountIcon;
    delete link.dataset.tabCountType;
    if (href) link.setAttribute("href", href);
    if (type) link.setAttribute("type", type);
    else link.removeAttribute("type");
  }
  // The link this added: first the same icon without the dot (a browser that keeps the last icon
  // it was given then keeps a plain one, never a dot with nothing waiting), then the link goes.
  const own = document.querySelector<HTMLLinkElement>(`${ICON_LINKS}[data-tab-count-own]`);
  if (!own) return;
  own.removeAttribute("type");
  own.href = own.dataset.tabCountOwn || FALLBACK_ICON;
  window.clearTimeout(ownLeaving);
  ownLeaving = window.setTimeout(() => document.querySelector(`${ICON_LINKS}[data-tab-count-own]`)?.remove(), OWN_LEAVES_MS);
}

/**
 * The browser tests' harness (as PanelErrorBoundary tells it): not a production build, and the
 * synthetic Supabase key. Only there may a test pin a wait shorter than 5 seconds.
 */
function onTestHarness(): boolean {
  try {
    return process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY === "test-anon";
  } catch {
    return false;
  }
}

type ChatTabCountProps = {
  /** The member's chat name, to tell a post that tags them from an announcement for everyone. */
  memberName?: string | null;
  /** "after": the pop-up alerts are on this page and refresh the bell's list first. */
  listsBy?: "own" | "after";
};

/** The tab's count, kept apart: if it ever fails, the chat around it stays up. */
export default function ChatTabCount(props: ChatTabCountProps) {
  return (
    <PanelErrorBoundary name="Tab count" label="The browser tab's count" variant="floating">
      <TabCount {...props} />
    </PanelErrorBoundary>
  );
}

function TabCount({
  memberName,
  listsBy = "own",
}: ChatTabCountProps) {
  const { data, wantLists, readHidden } = useSharedChatActivity();
  const buttonDms = useSyncExternalStore(subscribeUnreadDms, readUnreadDms, none);
  const goLiveAlerts = useSyncExternalStore(subscribeGoLiveShowing, readGoLiveShowing, none);
  const hidden = useSyncExternalStore(subscribeHidden, readHidden_, notHidden);

  // A hidden tab: the bell's numbers about once a minute (lib/chatHiddenBell.ts), nothing else.
  const readHiddenNow = useRef(readHidden);
  readHiddenNow.current = readHidden;
  useEffect(() => {
    let pinned: unknown = null;
    try {
      pinned = window.sessionStorage.getItem(HIDDEN_BELL_TEST_KEY);
    } catch {}
    const timer = new HiddenBellTimer(
      {
        hidden: () => document.hidden,
        online: () => navigator.onLine,
        now: () => Date.now(),
        random: () => Math.random(),
        setTimer: (run, ms) => window.setTimeout(run, ms),
        clearTimer: (id) => window.clearTimeout(id as number),
      },
      () => readHiddenNow.current(),
      hiddenBellConfig(pinned, onTestHarness()),
    );
    const sync = () => timer.sync();
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      timer.stop();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  // While hidden the DM list is not read, so the Unread DMs button's number stands still: the
  // bell's own DM number is used instead, until the button's number moves again after the tab is
  // shown (or a few seconds pass).
  const [bellDms, setBellDms] = useState(false);
  // What both numbers were when the tab was hidden: the bell can count a conversation the button
  // leaves out (hiddenUnreadDms).
  const [atHide, setAtHide] = useState<{ button: number; bell: number } | null>(null);
  const numbersNow = useRef({ button: buttonDms, bell: data.dmCount });
  numbersNow.current = { button: buttonDms, bell: data.dmCount };
  useEffect(() => {
    if (hidden) {
      setAtHide(numbersNow.current);
      setBellDms(true);
      return;
    }
    const timer = window.setTimeout(() => setBellDms(false), BELL_DMS_LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [hidden]);
  const buttonDmsWhenHidden = useRef(buttonDms);
  useEffect(() => {
    if (hidden) buttonDmsWhenHidden.current = buttonDms;
    else if (buttonDms !== buttonDmsWhenHidden.current) setBellDms(false);
  }, [hidden, buttonDms]);
  const ready = data !== emptyChatActivity;
  const unreadDms = bellDms && ready ? hiddenUnreadDms(data.dmCount, atHide) : buttonDms;

  // Tags: from the bell's list. In a hidden tab, and after it until the list has been read again,
  // also the room alerts that came since the list (tagsSinceList).
  const [listedCounts, setListedCounts] = useState<Record<string, number> | null>(null);
  const [sinceList, setSinceList] = useState(false);
  useEffect(() => {
    if (!ready || data.lists === false) return;
    setListedCounts({ ...(data.roomCounts as Record<string, number>) });
    if (!document.hidden) setSinceList(false);
  }, [ready, data]);
  useEffect(() => {
    if (hidden) setSinceList(true);
  }, [hidden]);
  const personalTags = useMemo(
    () => unseenPersonalTags(data, memberName) + (sinceList && listedCounts && data.lists === false ? tagsSinceList(data, listedCounts) : 0),
    [data, memberName, sinceList, listedCounts],
  );
  const count = tabWaitingCount({ unreadDms, goLiveAlerts, personalTags });

  // The title: the count in front, kept there when the page changes its title.
  useEffect(() => {
    const apply = () => {
      const wanted = tabTitle.next(document.title, count);
      if (document.title !== wanted) document.title = wanted;
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [count]);
  useEffect(
    () => () => {
      const plain = tabTitle.release(document.title);
      if (document.title !== plain) document.title = plain;
    },
    [],
  );

  // The icon. Where the page has icon links, each shows the dotted picture while something waits and
  // its own again after. The chat's pages name no tab icon of their own (only the home-screen one),
  // so there this adds one link with the chat's icon and the dot, and takes it away again at zero.
  const waiting = count > 0;
  useEffect(() => {
    if (!waiting) return;
    let on = true;
    window.clearTimeout(ownLeaving);
    const apply = () => {
      const links = [...document.querySelectorAll<HTMLLinkElement>(`${ICON_LINKS}:not([data-tab-count-own])`)];
      const own = document.querySelector<HTMLLinkElement>(`${ICON_LINKS}[data-tab-count-own]`);
      if (links.length === 0) {
        if (own) return;
        const base = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.href || new URL(FALLBACK_ICON, location.href).href;
        void dottedIcon(base, "").then((made) => {
          if (!on || !made || document.querySelector(ICON_LINKS)) return;
          const link = document.createElement("link");
          link.rel = "icon";
          link.dataset.tabCountOwn = base;
          link.type = made.startsWith("data:image/png") ? "image/png" : "image/svg+xml";
          link.href = made;
          document.head.appendChild(link);
        });
        return;
      }
      own?.remove();
      for (const link of links) {
        if (link.dataset.tabCountIcon) continue;
        const href = link.href;
        if (!href || href.startsWith("data:")) continue;
        const type = link.getAttribute("type") ?? "";
        void dottedIcon(href, type).then((made) => {
          if (!on || !made || !link.isConnected || link.dataset.tabCountIcon || link.href !== href) return;
          link.dataset.tabCountIcon = link.getAttribute("href") ?? href;
          link.dataset.tabCountType = type;
          link.setAttribute("type", made.startsWith("data:image/png") ? "image/png" : "image/svg+xml");
          link.setAttribute("href", made);
        });
      }
    };
    apply();
    // A page change can bring new icon links.
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true });
    return () => {
      on = false;
      watch.disconnect();
      restoreIcons();
    };
  }, [waiting]);

  // A numbers-only bell read keeps the last list. When it shows a newer room alert than the list
  // has, ask once for the list (the bell's own read, as when the bell is opened), a little later
  // and only if nobody else has brought it by then.
  const listed = useRef<Record<string, number>>({});
  const timer = useRef<number | null>(null);
  const wantListsNow = useRef(wantLists);
  wantListsNow.current = wantLists;
  useEffect(() => {
    if (data === emptyChatActivity) return;
    const through = { ...(data.roomThrough as Record<string, number>) };
    if (data.lists !== false) {
      listed.current = through;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      return;
    }
    // Never while hidden: the list waits until the tab is shown.
    if (hidden || timer.current !== null || !tagListIsBehind(data, listed.current)) return;
    const [least, most] = LIST_DELAY_MS[listsBy];
    timer.current = window.setTimeout(() => {
      timer.current = null;
      wantListsNow.current(true);
      wantListsNow.current(false);
    }, least + Math.floor(Math.random() * (most - least + 1)));
    // Asked for (or about to be): the same alert never asks twice, even if that read fails.
    listed.current = through;
  }, [data, listsBy, hidden]);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  return null;
}
