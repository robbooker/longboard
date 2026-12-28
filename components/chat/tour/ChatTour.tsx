"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { stepScreen, tourSteps, type StepId } from "@/content/chatTour";
import { localResult, type TourResult } from "@/lib/chatTour";
import { noteFeature } from "@/lib/chatUsage";
import { watchTourAvailability } from "./useTour";
import { tourPlacement } from "./placement";
import styles from "./ChatTour.module.css";

type Props = {
  account: string;
  automatic: boolean;
  phone: boolean;
  compactQuery: string;
  showList: (open: boolean) => void;
  onOpened: (previous: HTMLElement | null) => void;
  close: () => void;
};

// The current room precedes the cached room. Hidden drawers are still mounted.
function target(id: StepId | "list-bar") {
  const room = document.querySelector("main[data-chat-view]");
  const nodes = room?.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`);
  return Array.from(nodes ?? []).find(node => !node.closest("[hidden]"));
}

function place(card: HTMLElement, ring: HTMLElement, node?: HTMLElement) {
  const viewport = window.visualViewport;
  const view = {
    left: viewport?.offsetLeft ?? 0, top: viewport?.offsetTop ?? 0,
    width: viewport?.width ?? innerWidth, height: viewport?.height ?? innerHeight,
  };
  const box = node?.getBoundingClientRect();
  if (box) {
    Object.assign(ring.style, {
      left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px",
    });
  }
  card.style.width = Math.min(344, view.width - 20) + "px";
  const spot = tourPlacement(view, card.offsetWidth, card.scrollHeight + 2, box);
  card.style.maxHeight = spot.height + "px";
  card.style.left = spot.left + "px";
  card.style.top = spot.top + "px";
}

async function claimTour() {
  try {
    const response = await fetch("/api/chat/tour", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ result: "shown" }),
    });
    return response.ok && (await response.json())?.first === true;
  } catch {
    return false;
  }
}

export default function ChatTour({ account, automatic, phone, compactQuery, showList, onOpened, close }: Props) {
  // StrictMode can run the opening effect twice. Both runs must share one claim.
  const claim = useRef<Promise<boolean> | null>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const [steps, setSteps] = useState(() => tourSteps(id => !!target(id), phone, automatic, target("live")?.dataset.tourLabel));
  const direction = useRef(1);
  const acceptKeysAt = useRef(Infinity);
  const dismiss = useRef(close);
  dismiss.current = close;
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const dialog = useRef<HTMLDialogElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const ended = useRef(false);

  function finish(result: TourResult) {
    if (ended.current) return;
    ended.current = true;
    localResult(account, result);
    noteFeature("tour-" + result);
    void fetch("/api/chat/tour", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ result }), keepalive: true,
    }).catch(() => {});
    close();
  }
  function back() {
    direction.current = -1;
    setIndex(Math.max(0, index - 1));
  }
  function next() {
    direction.current = 1;
    if (index === 0 && !started.current) {
      noteFeature("tour-started");
      started.current = true;
    }
    if (index === steps.length - 1) finish("done");
    else setIndex(index + 1);
  }
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["Escape", "Enter", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    if (event.repeat || performance.now() < acceptKeysAt.current) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.key === "Escape") finish("skipped");
    else if (event.key === "ArrowLeft") back();
    else if (event.key === "ArrowRight" || (event.key === "Enter" && !(event.target instanceof HTMLButtonElement))) next();
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  useLayoutEffect(() => {
    const modal = dialog.current!;
    let cancelled = false;
    const availability = automatic ? watchTourAvailability() : null;
    let nav: HTMLElement | null = null;
    let scroll = 0;
    const key = (event: KeyboardEvent) => keys.current(event);
    const show = () => {
      if (cancelled) return;
      availability?.stop();
      try {
        const previous = document.activeElement;
        nav = target("find")?.closest("nav") ?? null;
        scroll = nav?.scrollTop ?? 0;
        modal.showModal();
        acceptKeysAt.current = performance.now() + 400;
        card.current?.focus({ preventScroll: true });
        window.addEventListener("keydown", key, true);
        onOpened(previous instanceof HTMLElement ? previous : null);
      } catch {
        dismiss.current();
      }
    };
    const open = async () => {
      if (cancelled) return;
      claim.current ??= claimTour();
      const first = await claim.current;
      if (cancelled) return;
      if (!first) return dismiss.current();
      // The member may have started typing or opened another surface during the request.
      availability?.whenFree(show);
    };
    if (availability) availability.whenFree(open);
    else show();
    return () => {
      cancelled = true;
      availability?.stop();
      window.removeEventListener("keydown", key, true);
      if (modal.open) {
        modal.close();
        if (nav) nav.scrollTop = scroll;
      }
    };
  }, [automatic, onOpened]);

  useLayoutEffect(() => {
    const panel = card.current!, outline = ring.current!;
    const compact = matchMedia(compactQuery);
    const screen = stepScreen(step, phone);
    const prepare = () => {
      if (screen !== "any") showList(compact.matches && screen === "list");
    };
    prepare();
    compact.addEventListener("change", prepare);
    place(panel, outline);
    // Back disappears on Welcome. Recover focus only when the focused control went away.
    if (dialog.current?.open && !panel.contains(document.activeElement)) nextButton.current?.focus({ preventScroll: true });
    let frame: number, last: HTMLElement | undefined;
    let originalMargin = "";
    let missingSince = 0;
    const restore = () => {
      if (last && step.id === "conversation") last.style.marginBottom = originalMargin;
    };
    // Only while open. Layout can move without a resize (folds, fonts, sliding drawers).
    const measure = () => {
      if (!dialog.current?.open) return;
      const node = screen === "any" ? undefined : target(step.id);
      if (screen !== "any" && (!node || !node.getClientRects().length || node.closest("[inert]"))) {
        missingSince ||= performance.now();
        // Keep a readable, centred card during a drawer transition or a header remount.
        outline.style.cssText = "";
        outline.dataset.center = "true";
        place(panel, outline);
        if (performance.now() - missingSince > 450) {
          setSteps(steps.filter(item => item.id !== step.id));
          setIndex(direction.current < 0 ? index - 1 : index);
        }
        return;
      }
      missingSince = 0;
      if (node) delete outline.dataset.center;
      if (last !== node) {
        restore();
        last = node;
        originalMargin = node?.style.marginBottom ?? "";
      }
      if (node && screen === "list") {
        const rect = node.getBoundingClientRect();
        const nav = node.closest("nav")?.getBoundingClientRect();
        const bar = phone ? target("list-bar")?.getBoundingClientRect() : null;
        const start = step.id === "bell" || step.id === "settings" ? nav?.top : bar?.bottom ?? nav?.top;
        if (nav && (rect.top < (start ?? 0) || rect.bottom > nav.bottom)) {
          node.scrollIntoView({ block: "center", behavior: "instant" });
        }
      }
      // A full-width message log can fill the entire phone. Make room below it temporarily.
      if (node && step.id === "conversation") {
        const box = node.getBoundingClientRect();
        const height = window.visualViewport?.height ?? innerHeight;
        const top = window.visualViewport?.offsetTop ?? 0;
        const reserve = Math.min(height * 0.45, panel.scrollHeight + 28);
        const originalBottom = box.bottom + (parseFloat(node.style.marginBottom) || 0);
        node.style.marginBottom = Math.max(0, Math.min(originalBottom - box.top - 60, reserve - top - height + originalBottom)) + "px";
      }
      place(panel, outline, node);
    };
    const follow = () => {
      try {
        measure();
        frame = requestAnimationFrame(follow);
      } catch {
        dismiss.current();
      }
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      compact.removeEventListener("change", prepare);
      restore();
    };
  }, [step, steps, index, phone, compactQuery, showList]);

  const welcome = step.id === "welcome";
  return (
    <dialog ref={dialog} className={styles.dialog} role="dialog" aria-labelledby="tour-heading" aria-describedby="tour-copy"
      onCancel={event => { event.preventDefault(); finish("skipped"); }}>
      <div className={styles.announcement} aria-live="polite" aria-atomic="true">
        {`Step ${index + 1} of ${steps.length}. ${step.title}. ${step.text}`}
      </div>
      <div key={step.id} ref={ring} className={styles.ring} data-tour-ring={step.id} data-center={step.screen === "any" || undefined} />
      <div ref={card} className={styles.card} data-tour-step={step.id}
        tabIndex={-1}>
        <div>
          <div className={styles.count}>{index + 1} of {steps.length}</div>
          <h2 className={styles.title} id="tour-heading">{step.title}</h2>
          <p id="tour-copy">{step.text}</p>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.skip} onClick={() => finish("skipped")}>{welcome ? "Not now" : "Skip tour"}</button>
          {!welcome && <button type="button" onClick={back}>Back</button>}
          <button ref={nextButton} type="button" className={styles.next} onClick={next}>
            {welcome ? "Start the tour" : step.id === "done" ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
