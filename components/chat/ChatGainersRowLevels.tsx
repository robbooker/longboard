"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { priceLabel } from "@/lib/chatGainersFacts";
import {
  formatLevelPct,
  parseGainersLevelsData,
  parseGainersLevelsTicker,
  type GainersLevelsPayload,
  type Level,
} from "@/lib/gainersLevels";
import styles from "./ChatGainersTable.module.css";

const LEVELS_REFRESH_MS = 60_000;

export type RowLevelsState =
  | { status: "loading"; data?: GainersLevelsPayload }
  | { status: "ready"; data: GainersLevelsPayload }
  | { status: "failed"; data?: GainersLevelsPayload };

const formatMoney = (price: number) => priceLabel({ price, changePct: null, volume: null });
const isTabVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

/**
 * Loads levels only for currently opened rows, keeps the result while a row stays open,
 * refreshes every 60 seconds while the tab is visible, and pauses timers when hidden.
 */
export function useGainersRowLevels(openSyms: readonly string[]) {
  const [levels, setLevels] = useState<Record<string, RowLevelsState>>({});
  const levelsRef = useRef<Record<string, RowLevelsState>>({});
  levelsRef.current = levels;
  const reads = useRef(new Map<string, AbortController>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const active = useRef(new Set<string>());

  const stopSym = useCallback((sym: string) => {
    const timer = timers.current.get(sym);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(sym);
    }
    const controller = reads.current.get(sym);
    if (controller) {
      controller.abort();
      reads.current.delete(sym);
    }
  }, []);

  const fetchSym = useCallback(
    (sym: string, isRefresh: boolean) => {
      stopSym(sym);
      const ticker = parseGainersLevelsTicker(sym.trim().toUpperCase());
      if (!ticker) {
        if (!isRefresh) setLevels((all) => ({ ...all, [sym]: { status: "failed" } }));
        return;
      }

      const controller = new AbortController();
      reads.current.set(sym, controller);

      if (!isRefresh) {
        setLevels((all) => ({ ...all, [sym]: { status: "loading" } }));
      }

      fetch(`/api/chat/gainers/levels?ticker=${encodeURIComponent(ticker)}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
        .then((body: unknown) => {
          const data = parseGainersLevelsData(body, ticker);
          if (!data) throw new Error("invalid levels payload");
          if (controller.signal.aborted) return;
          setLevels((all) => ({ ...all, [sym]: { status: "ready", data } }));
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setLevels((all) => {
            const existing = all[sym]?.data;
            if (isRefresh && existing) return { ...all, [sym]: { status: "ready", data: existing } };
            return { ...all, [sym]: { status: "failed" } };
          });
        })
        .finally(() => {
          if (reads.current.get(sym) === controller) reads.current.delete(sym);
          if (!controller.signal.aborted && active.current.has(sym) && isTabVisible()) {
            const timer = setTimeout(() => {
              if (active.current.has(sym) && isTabVisible()) fetchSym(sym, true);
            }, LEVELS_REFRESH_MS);
            timers.current.set(sym, timer);
          }
        });
    },
    [stopSym],
  );

  const openKey = openSyms.join("\0");

  useEffect(() => {
    const next = new Set(openKey ? openKey.split("\0") : []);
    for (const sym of active.current) {
      if (!next.has(sym)) {
        active.current.delete(sym);
        stopSym(sym);
      }
    }
    for (const sym of next) {
      if (!active.current.has(sym)) {
        active.current.add(sym);
        fetchSym(sym, false);
      }
    }
  }, [openKey, fetchSym, stopSym]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        for (const sym of active.current) {
          fetchSym(sym, Boolean(levelsRef.current[sym]?.data));
        }
      } else {
        timers.current.forEach((timer) => clearTimeout(timer));
        timers.current.clear();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [fetchSym]);

  useEffect(() => {
    const activeSet = active.current;
    const readMap = reads.current;
    const timerMap = timers.current;
    return () => {
      activeSet.clear();
      timerMap.forEach((timer) => clearTimeout(timer));
      timerMap.clear();
      readMap.forEach((controller) => controller.abort());
      readMap.clear();
    };
  }, []);

  return levels;
}

function LevelSlotRow({ role, level }: { role: "Resistance" | "Support"; level: Level | null }) {
  return (
    <li className={styles.rowLevelsRow} data-row-level-role={role.toLowerCase()}>
      <span className={styles.rowLevelsRole}>{role}</span>
      {level ? (
        <>
          <span className={styles.rowLevelsLabel} data-row-level-label>
            {level.label}
          </span>
          <span className={styles.rowLevelsPrice} data-row-level-price>
            {formatMoney(level.price)}
          </span>
          <span
            className={`${styles.rowLevelsPct} ${level.pct >= 0 ? styles.rowLevelsPctUp : styles.rowLevelsPctDown}`}
            data-row-level-pct
          >
            {formatLevelPct(level.pct)}
          </span>
        </>
      ) : (
        <span className={styles.rowLevelsEmpty} data-row-level-empty>
          <span aria-hidden="true">—</span>
          <span className={styles.srOnly}>none</span>
        </span>
      )}
    </li>
  );
}

export default function GainersRowLevels({
  sym,
  state,
  phone = false,
}: {
  sym: string;
  state: RowLevelsState | undefined;
  phone?: boolean;
}) {
  if (state?.status === "failed" && !state.data) return null;

  const data = state?.data;
  const resistanceSlots: [Level | null, Level | null] = data
    ? [data.above[1] ?? null, data.above[0] ?? null]
    : [null, null];
  const supportSlots: [Level | null, Level | null] = data
    ? [data.below[0] ?? null, data.below[1] ?? null]
    : [null, null];

  return (
    <section
      className={phone ? `${styles.rowLevels} ${styles.rowLevelsPhone}` : styles.rowLevels}
      aria-label={`${sym} price levels`}
      data-row-levels={sym}
      data-row-levels-status={state?.status ?? "loading"}
    >
      <h3 className={styles.rowLevelsHead}>Levels</h3>
      {data ? (
        <ul className={styles.rowLevelsList}>
          <LevelSlotRow role="Resistance" level={resistanceSlots[0]} />
          <LevelSlotRow role="Resistance" level={resistanceSlots[1]} />
          <li className={styles.rowLevelsDivider} data-row-levels-price>
            <span>Price {formatMoney(data.price)}</span>
          </li>
          <LevelSlotRow role="Support" level={supportSlots[0]} />
          <LevelSlotRow role="Support" level={supportSlots[1]} />
        </ul>
      ) : (
        <p className={`${styles.rowLevelsNote} ${styles.lookingUp}`} role="status">
          Loading levels…
        </p>
      )}
    </section>
  );
}
