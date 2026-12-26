"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { parseGoalGrid, type GoalGrid } from "@/lib/goalGrid/model";

/** How long after the last change the grid is saved. */
export const GOAL_GRID_SAVE_DELAY_MS = 700;
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;

/**
 * "saved": the server has what is on screen. "saving": a change is waiting or on its way.
 * "retrying": the last save failed and another is coming. "stopped": the server refused the grid
 * and will again. "off": the saved grid could not be read when the page opened, so nothing is
 * saved over it.
 */
export type GoalGridSaveState = "saved" | "saving" | "retrying" | "stopped" | "off";

/**
 * The member's grid on this page, saved to the server as they go. A change shows at once and is
 * saved a moment after the last one. Only one save is ever on its way: changes made meanwhile go
 * in the next one. A failed save is tried again, a little later each time, and the state says so.
 * Leaving the page saves what is waiting. Coming back to the page with nothing unsaved reads the
 * grid again, so a change made on another device shows up.
 */
export function useGoalGridSave(initial: GoalGrid, canSave: boolean) {
  const [grid, setGrid] = useState(initial);
  const [state, setState] = useState<GoalGridSaveState>(canSave ? "saved" : "off");
  const live = useRef(initial);
  const saved = useRef(JSON.stringify(initial));
  const busy = useRef(false);
  const stopped = useRef(!canSave);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushRef = useRef<(keepalive?: boolean) => void>(() => {});

  const flush = useCallback(async (keepalive = false) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (stopped.current || busy.current) return;
    const body = JSON.stringify(live.current);
    if (body === saved.current) {
      failures.current = 0;
      setState("saved");
      return;
    }
    busy.current = true;
    let outcome: "ok" | "retry" | "stop" = "retry";
    try {
      const response = await fetch("/api/chat/goal-grid", { method: "PUT", headers: { "Content-Type": "application/json" }, body: `{"grid":${body}}`, keepalive });
      // A save the server refuses (any 4xx) it will refuse next time too: stop and say so. Only a
      // failure that can pass (offline, a busy server, "slow down") is tried again.
      const refused = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
      outcome = response.ok ? "ok" : refused ? "stop" : "retry";
    } catch {
      outcome = "retry";
    }
    busy.current = false;
    if (outcome === "ok") {
      saved.current = body;
      failures.current = 0;
      if (JSON.stringify(live.current) === body) setState("saved");
      else flushRef.current();
    } else if (outcome === "stop") {
      stopped.current = true;
      setState("stopped");
    } else {
      failures.current += 1;
      setState("retrying");
      timer.current = setTimeout(() => flushRef.current(), Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (failures.current - 1)));
    }
  }, []);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  /** The grid as it is this instant, including a change made earlier in the same click. */
  const current = useCallback(() => live.current, []);

  const change = useCallback((next: GoalGrid | ((grid: GoalGrid) => GoalGrid)) => {
    const value = typeof next === "function" ? next(live.current) : next;
    if (value === live.current) return;
    live.current = value;
    setGrid(value);
    if (stopped.current) return;
    // While a failed save waits for its next try, the wait stands: the change goes with it.
    if (failures.current > 0 && timer.current) return;
    if (failures.current === 0) setState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flushRef.current(), GOAL_GRID_SAVE_DELAY_MS);
  }, []);

  useEffect(() => {
    const clean = () => !stopped.current && !busy.current && !timer.current && JSON.stringify(live.current) === saved.current;
    let reading = false;
    const refresh = async () => {
      if (reading || !clean()) return;
      reading = true;
      try {
        const response = await fetch("/api/chat/goal-grid", { cache: "no-store" });
        const fresh = response.ok ? parseGoalGrid((await response.json())?.grid) : null;
        const text = fresh ? JSON.stringify(fresh) : null;
        // Anything typed while the read was on its way wins: it is about to be saved.
        if (fresh && text && text !== saved.current && clean()) {
          live.current = fresh;
          saved.current = text;
          setGrid(fresh);
        }
      } catch {
        // The grid on screen stays as it is.
      } finally {
        reading = false;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushRef.current(true);
      else void refresh();
    };
    const onHide = () => flushRef.current(true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      // Leaving by a link inside the app: what is waiting is sent now.
      flushRef.current(true);
    };
  }, []);

  return { grid, state, change, current };
}
