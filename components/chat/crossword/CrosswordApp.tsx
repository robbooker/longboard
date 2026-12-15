"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  cleanLetters,
  cleanRevealed,
  emptyLetters,
  emptyRevealed,
  formatCrosswordTime,
  formatPublishDate,
  getActiveClue,
  getWordCells,
  initialSelection,
  isClueFilled,
  isGridFull,
  isSolved,
  moveByArrow,
  nextCellAfterType,
  pickFurtherProgress,
  revealedSetFromString,
  revealedStringFromSet,
  selectCell,
  solutionLetters,
  stepBackspace,
  stepClue,
  stepEmptyCell,
  toggleDirection,
  type CrosswordClue,
  type CrosswordDetailResponse,
  type CrosswordDirection,
  type CrosswordProgress,
  type CrosswordPuzzle,
  type CrosswordSelection,
  type CrosswordSummary,
} from "@/lib/crossword";
import { isLightChatTheme } from "@/lib/chatTheme";
import { useChatTheme } from "../room/useChatTheme";
import CrosswordArchive from "./CrosswordArchive";
import CrosswordGrid from "./CrosswordGrid";
import CrosswordKeyboard from "./CrosswordKeyboard";
import pageStyles from "../ChatPageView.module.css";
import styles from "./CrosswordApp.module.css";

type CrosswordAppProps = {
  compact?: boolean;
  active?: boolean;
  visible?: boolean;
};

type StoredLocalProgress = CrosswordProgress & {
  pendingClear?: boolean;
};

type SaveSnapshot = {
  puzzleId: string;
  letters: string;
  revealed: string;
  seconds: number;
  checks: number;
  reveals: number;
  solvedAt: string | null;
  changedAt: string | null;
};

type SaveResponse = {
  letters?: string;
  revealed?: string;
  seconds?: number;
  checks?: number;
  reveals?: number;
  solvedAt?: string | null;
  updatedAt?: string | null;
};

type ListResponse = {
  accountId?: string;
  puzzles?: CrosswordSummary[];
};

const STORAGE_PREFIX = "lb-crossword-v2:";
const SAVE_DEBOUNCE_MS = 2_000;
const RETRY_BACKOFF_MS = [5_000, 15_000, 60_000] as const;
const IDLE_PAUSE_MS = 120_000;

function localStorageKey(accountId: string, puzzleId: string): string {
  return `${STORAGE_PREFIX}${accountId}:${puzzleId}`;
}

function readLocalProgress(accountId: string, puzzleId: string): StoredLocalProgress | null {
  if (!accountId) return null;
  try {
    const raw = window.localStorage.getItem(localStorageKey(accountId, puzzleId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLocalProgress;
    if (!parsed || typeof parsed !== "object" || typeof parsed.letters !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalProgress(accountId: string, puzzleId: string, progress: StoredLocalProgress): void {
  if (!accountId) return;
  try {
    window.localStorage.setItem(localStorageKey(accountId, puzzleId), JSON.stringify(progress));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function replaceCharAt(str: string, index: number, char: string): string {
  return str.slice(0, index) + char + str.slice(index + 1);
}

// A device that types on a real keyboard: every device whose main pointer is not a finger. This is
// the exact opposite of when the on-screen keyboard shows (pointer: coarse), so one of the two is
// always there; a keyboard-only device (pointer: none) counts too.
function isFinePointerDevice(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(pointer: coarse)").matches;
}

export default function CrosswordApp({ compact = false, active = true, visible = true }: CrosswordAppProps) {
  // Only for the grid's ink (solid on the light looks, a mid tone on the dark ones); every other
  // colour comes from the chat's own variables.
  const { theme } = useChatTheme();
  const [view, setView] = useState<"play" | "archive">("play");
  const [listLoading, setListLoading] = useState(true);
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState("");
  const [puzzles, setPuzzles] = useState<CrosswordSummary[]>([]);

  const [puzzleLoading, setPuzzleLoading] = useState(false);
  const [puzzleError, setPuzzleError] = useState("");
  const [puzzle, setPuzzle] = useState<CrosswordPuzzle | null>(null);
  const [letters, setLetters] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [checks, setChecks] = useState(0);
  const [reveals, setReveals] = useState(0);
  const [solvedAt, setSolvedAt] = useState<string | null>(null);
  const [selection, setSelection] = useState<CrosswordSelection | null>(null);
  const [wrongCells, setWrongCells] = useState<Set<number>>(() => new Set());
  const [revealedCells, setRevealedCells] = useState<Set<number>>(() => new Set());
  const [idlePaused, setIdlePaused] = useState(false);

  // Bumped to hand the keyboard back to the grid (fine-pointer open, clue click, tool button).
  const [focusRequest, setFocusRequest] = useState(0);
  const focusGrid = useCallback(() => setFocusRequest((n) => n + 1), []);

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [tabVisible, setTabVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );

  const accountIdRef = useRef<string>("");
  const menuRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingAfterFlightRef = useRef(false);
  const pendingClearRef = useRef(false);
  const dirtyRef = useRef(false);
  const changeVersionRef = useRef(0);
  const activePuzzleIdRef = useRef<string | null>(null);
  const latestStateRef = useRef<SaveSnapshot | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const viewRef = useRef(view);
  const visibleRef = useRef(visible);
  const activeRef = useRef(active);
  const tabVisibleRef = useRef(tabVisible);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  useEffect(() => {
    tabVisibleRef.current = tabVisible;
  }, [tabVisible]);

  const latestPublished = useMemo(
    () => puzzles.find((p) => !p.upcoming) ?? null,
    [puzzles],
  );

  const solved = useMemo(() => {
    if (!puzzle) return false;
    return Boolean(solvedAt) || isSolved(puzzle.grid, letters);
  }, [puzzle, letters, solvedAt]);

  const fullWithMistakes = useMemo(() => {
    if (!puzzle || solved) return false;
    return isGridFull(puzzle.grid, letters) && !isSolved(puzzle.grid, letters);
  }, [puzzle, letters, solved]);

  const noteActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
    setIdlePaused((prev) => (prev ? false : prev));
  }, []);

  const clearTimers = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  // Keep summary row in sync when a puzzle is played or solved.
  useEffect(() => {
    if (!puzzle) return;
    setPuzzles((prev) =>
      prev.map((item) => {
        if (item.id !== puzzle.id) return item;
        const nextStatus = solved
          ? "solved"
          : letters.split("").some((ch) => ch >= "A" && ch <= "Z")
            ? "started"
            : "new";
        if (item.status === nextStatus && item.seconds === seconds && item.solvedAt === solvedAt) {
          return item;
        }
        return { ...item, status: nextStatus, seconds, solvedAt };
      }),
    );
  }, [puzzle, letters, seconds, solved, solvedAt]);

  const flushSaveRef = useRef<(keepalive?: boolean) => void>(() => {});

  const scheduleRetry = useCallback(() => {
    if (retryTimerRef.current) return;
    if (!dirtyRef.current || !latestStateRef.current) return;
    if (viewRef.current !== "play" || !visibleRef.current || !tabVisibleRef.current) return;
    const delay = RETRY_BACKOFF_MS[Math.min(retryCountRef.current, RETRY_BACKOFF_MS.length - 1)];
    retryCountRef.current += 1;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      if (dirtyRef.current && viewRef.current === "play" && visibleRef.current && tabVisibleRef.current) {
        flushSaveRef.current(false);
      }
    }, delay);
  }, []);

  const flushSave = useCallback(
    (keepalive = false) => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const snap = latestStateRef.current;
      const acctId = accountIdRef.current;
      if (!snap || !acctId || !dirtyRef.current) return;
      if (inFlightRef.current && !keepalive) {
        pendingAfterFlightRef.current = true;
        return;
      }

      const sentVersion = changeVersionRef.current;
      const sentClear = pendingClearRef.current;
      const sentPuzzleId = snap.puzzleId;

      dirtyRef.current = false;
      pendingAfterFlightRef.current = false;
      if (!keepalive) inFlightRef.current = true;

      const payload = JSON.stringify({
        letters: snap.letters,
        revealed: snap.revealed,
        seconds: snap.seconds,
        checks: snap.checks,
        reveals: snap.reveals,
        clear: sentClear,
      });

      fetch(`/api/chat/crossword/${sentPuzzleId}/progress`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: payload,
        keepalive,
      })
        .then(async (res) => {
          if (!keepalive) inFlightRef.current = false;
          if (!res.ok) {
            if (activePuzzleIdRef.current === sentPuzzleId) {
              dirtyRef.current = true;
              if (sentClear) pendingClearRef.current = true;
              if (!keepalive) scheduleRetry();
            }
            return;
          }

          retryCountRef.current = 0;
          if (sentClear && activePuzzleIdRef.current === sentPuzzleId) {
            pendingClearRef.current = false;
          }

          const data = (await res.json().catch(() => null)) as SaveResponse | null;
          if (data && activePuzzleIdRef.current === sentPuzzleId) {
            const serverSolved = typeof data.solvedAt === "string" && data.solvedAt.length > 0;
            const isLatestRequest = changeVersionRef.current === sentVersion;

            if (serverSolved) {
              // Server is the authority once solved: solved response always wins.
              dirtyRef.current = false;
              pendingAfterFlightRef.current = false;
              pendingClearRef.current = false;
              const nextLetters = typeof data.letters === "string" ? data.letters : snap.letters;
              const nextRevealed = typeof data.revealed === "string" ? data.revealed : snap.revealed;
              const nextSeconds = typeof data.seconds === "number" ? data.seconds : snap.seconds;
              const nextChecks = typeof data.checks === "number" ? data.checks : snap.checks;
              const nextReveals = typeof data.reveals === "number" ? data.reveals : snap.reveals;
              const nextSolvedAt = data.solvedAt!;
              const nextUpdatedAt = typeof data.updatedAt === "string" ? data.updatedAt : nextSolvedAt;

              setLetters(nextLetters);
              setRevealedCells(revealedSetFromString(nextRevealed));
              setWrongCells(new Set());
              setSeconds(nextSeconds);
              setChecks(nextChecks);
              setReveals(nextReveals);
              setSolvedAt(nextSolvedAt);

              latestStateRef.current = {
                puzzleId: sentPuzzleId,
                letters: nextLetters,
                revealed: nextRevealed,
                seconds: nextSeconds,
                checks: nextChecks,
                reveals: nextReveals,
                solvedAt: nextSolvedAt,
                changedAt: nextUpdatedAt,
              };
              writeLocalProgress(acctId, sentPuzzleId, {
                letters: nextLetters,
                revealed: nextRevealed,
                seconds: nextSeconds,
                checks: nextChecks,
                reveals: nextReveals,
                solvedAt: nextSolvedAt,
                updatedAt: nextUpdatedAt,
                changedAt: nextUpdatedAt,
              });
              return;
            }

            if (isLatestRequest) {
              const nextRevealed = typeof data.revealed === "string" ? data.revealed : snap.revealed;
              const nextSeconds = typeof data.seconds === "number" ? data.seconds : snap.seconds;
              const nextChecks = typeof data.checks === "number" ? data.checks : snap.checks;
              const nextReveals = typeof data.reveals === "number" ? data.reveals : snap.reveals;
              const nextUpdatedAt = typeof data.updatedAt === "string" ? data.updatedAt : snap.changedAt;

              setRevealedCells(revealedSetFromString(nextRevealed));
              setSeconds(nextSeconds);
              setChecks(nextChecks);
              setReveals(nextReveals);

              if (latestStateRef.current && latestStateRef.current.puzzleId === sentPuzzleId) {
                latestStateRef.current = {
                  ...latestStateRef.current,
                  revealed: nextRevealed,
                  seconds: nextSeconds,
                  checks: nextChecks,
                  reveals: nextReveals,
                  changedAt: nextUpdatedAt,
                };
              }
              writeLocalProgress(acctId, sentPuzzleId, {
                letters: snap.letters,
                revealed: nextRevealed,
                seconds: nextSeconds,
                checks: nextChecks,
                reveals: nextReveals,
                solvedAt: null,
                updatedAt: nextUpdatedAt,
                changedAt: nextUpdatedAt,
              });
            }
          }

          if (!keepalive && activePuzzleIdRef.current === sentPuzzleId && (pendingAfterFlightRef.current || dirtyRef.current)) {
            dirtyRef.current = true;
            pendingAfterFlightRef.current = false;
            flushSaveRef.current(false);
          }
        })
        .catch(() => {
          if (!keepalive) inFlightRef.current = false;
          if (activePuzzleIdRef.current === sentPuzzleId) {
            dirtyRef.current = true;
            if (sentClear) pendingClearRef.current = true;
            if (!keepalive) scheduleRetry();
          }
        });
    },
    [scheduleRetry],
  );

  useEffect(() => {
    flushSaveRef.current = flushSave;
  }, [flushSave]);

  const scheduleSave = useCallback(
    (immediate = false) => {
      dirtyRef.current = true;
      retryCountRef.current = 0;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (inFlightRef.current) {
        pendingAfterFlightRef.current = true;
        return;
      }
      if (immediate) {
        flushSave(false);
        return;
      }
      saveTimerRef.current = setTimeout(() => {
        flushSave(false);
      }, SAVE_DEBOUNCE_MS);
    },
    [flushSave],
  );

  // Flush on page hide / unmount and track document visibility for the timer and retry backoff.
  useEffect(() => {
    const onVis = () => {
      const isVis = document.visibilityState === "visible";
      tabVisibleRef.current = isVis;
      setTabVisible(isVis);
      if (!isVis) {
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        flushSave(true);
      } else {
        lastActivityRef.current = Date.now();
        if (dirtyRef.current && !inFlightRef.current && !saveTimerRef.current) {
          scheduleRetry();
        }
      }
    };
    const onPageHide = () => flushSave(true);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      clearTimers();
      flushSave(true);
    };
  }, [flushSave, clearTimers, scheduleRetry]);

  // Flush and pause retries when hidden inside a Quad/Six card or switching to Archive.
  useEffect(() => {
    if (!visible || view === "archive") {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      flushSave(false);
    } else if (dirtyRef.current && !inFlightRef.current && !saveTimerRef.current) {
      scheduleRetry();
    }
  }, [visible, view, flushSave, scheduleRetry]);

  // Close tools disclosure on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setConfirmClear(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  const loadPuzzle = useCallback(
    async (id: string) => {
      flushSave(false);
      clearTimers();
      inFlightRef.current = false;
      pendingAfterFlightRef.current = false;
      pendingClearRef.current = false;
      dirtyRef.current = false;
      retryCountRef.current = 0;
      changeVersionRef.current += 1;

      setView("play");
      setMenuOpen(false);
      setConfirmClear(false);
      setPuzzleLoading(true);
      setPuzzleError("");
      setIdlePaused(false);
      lastActivityRef.current = Date.now();
      activePuzzleIdRef.current = id;
      // Opening a different puzzle: take the old one off the screen while the new one loads, so
      // the wrong grid is never shown (or typed into) under the new choice.
      setPuzzle((prev) => (prev && prev.id === id ? prev : null));

      try {
        const res = await fetch(`/api/chat/crossword/${id}`, { cache: "no-store" });
        if (!res.ok) throw new Error("Could not load the crossword.");
        const data = (await res.json()) as CrosswordDetailResponse;
        if (activePuzzleIdRef.current !== id) return;

        if (typeof data.accountId === "string" && data.accountId) {
          accountIdRef.current = data.accountId;
        }
        const acctId = accountIdRef.current;

        // Only read per-account localStorage once the verified account id is known.
        const local = acctId ? readLocalProgress(acctId, id) : null;
        const chosen = pickFurtherProgress(data.puzzle.grid, data.progress, local);
        const chosenRevealed = cleanRevealed(data.puzzle.grid, chosen.revealed ?? "") ?? emptyRevealed(data.puzzle.grid);
        const chosenChangedAt = chosen.changedAt ?? chosen.updatedAt ?? null;

        setPuzzle(data.puzzle);
        setLetters(chosen.letters);
        setSeconds(chosen.seconds);
        setChecks(chosen.checks);
        setReveals(chosen.reveals);
        setSolvedAt(chosen.solvedAt);
        setSelection(initialSelection(data.puzzle, chosen.letters));
        setWrongCells(new Set());
        setRevealedCells(revealedSetFromString(chosenRevealed));
        setIdlePaused(false);
        lastActivityRef.current = Date.now();

        latestStateRef.current = {
          puzzleId: data.puzzle.id,
          letters: chosen.letters,
          revealed: chosenRevealed,
          seconds: chosen.seconds,
          checks: chosen.checks,
          reveals: chosen.reveals,
          solvedAt: chosen.solvedAt,
          changedAt: chosenChangedAt,
        };

        if (acctId) {
          writeLocalProgress(acctId, id, {
            ...chosen,
            revealed: chosenRevealed,
            changedAt: chosenChangedAt,
            pendingClear: local?.pendingClear === true,
          });
        }

        // If local was newer than server, sync server right away.
        const serverLetters = data.progress ? cleanLetters(data.puzzle.grid, data.progress.letters) : null;
        const serverRevealed = data.progress
          ? (cleanRevealed(data.puzzle.grid, data.progress.revealed ?? "") ?? emptyRevealed(data.puzzle.grid))
          : null;
        const serverSolved = Boolean(data.progress?.solvedAt);
        const localAhead =
          !serverSolved &&
          acctId !== "" &&
          local !== null &&
          (!data.progress ||
            chosen.letters !== serverLetters ||
            chosenRevealed !== serverRevealed ||
            chosen.seconds > data.progress.seconds ||
            chosen.checks > data.progress.checks ||
            chosen.reveals > data.progress.reveals);

        if (localAhead && (chosen.letters !== emptyLetters(data.puzzle.grid) || chosen.seconds > 0 || local?.pendingClear)) {
          pendingClearRef.current = local?.pendingClear === true;
          dirtyRef.current = true;
          scheduleSave(false);
        } else {
          dirtyRef.current = false;
          pendingClearRef.current = false;
        }

        // On fine-pointer devices, focus the grid right away unless this is an inactive card.
        if (activeRef.current && visibleRef.current && isFinePointerDevice()) {
          focusGrid();
        }
      } catch {
        if (activePuzzleIdRef.current === id) {
          setPuzzleError("Could not load the crossword.");
        }
      } finally {
        if (activePuzzleIdRef.current === id) {
          setPuzzleLoading(false);
        }
      }
    },
    [flushSave, clearTimers, scheduleSave, focusGrid],
  );

  // Initial load: fetch puzzle list, then open this week's puzzle automatically.
  // `call.cancelled` is set when the effect that started this load has been cleaned up (the app
  // closed, or React's development double-run of effects): a cancelled load changes nothing, so
  // the puzzle is opened once and a late second opening cannot reset the selected square.
  const loadList = useCallback(
    async (openLatest: boolean, call?: { cancelled: boolean }) => {
      setListLoading(true);
      setListError("");
      try {
        const res = await fetch("/api/chat/crossword", { cache: "no-store" });
        if (!res.ok) throw new Error("Could not load the crossword.");
        const data = (await res.json()) as ListResponse;
        if (call?.cancelled) return;
        if (typeof data.accountId === "string" && data.accountId) {
          accountIdRef.current = data.accountId;
        }
        const items = Array.isArray(data.puzzles) ? data.puzzles : [];
        setPuzzles(items);
        setListLoaded(true);
        if (openLatest) {
          const latest = items.find((p) => !p.upcoming) ?? null;
          if (latest) {
            void loadPuzzle(latest.id);
          } else {
            setPuzzle(null);
          }
        }
      } catch {
        if (!call?.cancelled) setListError("Could not load the crossword.");
      } finally {
        if (!call?.cancelled) setListLoading(false);
      }
    },
    [loadPuzzle],
  );

  useEffect(() => {
    const call = { cancelled: false };
    void loadList(true, call);
    return () => {
      call.cancelled = true;
    };
  }, [loadList]);

  // Timer: ticks only while playing an unsolved puzzle that is visible and active (pauses after 2 min idle).
  const timerRunning = Boolean(puzzle) && view === "play" && !solved && visible && tabVisible && !idlePaused;
  useEffect(() => {
    if (!timerRunning) return;
    const id = setInterval(() => {
      if (Date.now() - lastActivityRef.current >= IDLE_PAUSE_MS) {
        setIdlePaused(true);
        return;
      }
      setSeconds((prev) => {
        const next = prev + 1;
        const snap = latestStateRef.current;
        if (snap) {
          latestStateRef.current = { ...snap, seconds: next };
          // Note: timer ticks do NOT advance changedAt, so an idle tab never overrides edits from another device.
          if (accountIdRef.current) {
            writeLocalProgress(accountIdRef.current, snap.puzzleId, {
              letters: snap.letters,
              revealed: snap.revealed,
              seconds: next,
              checks: snap.checks,
              reveals: snap.reveals,
              solvedAt: snap.solvedAt,
              changedAt: snap.changedAt,
              pendingClear: pendingClearRef.current,
            });
          }
        }
        return next;
      });
    }, 1_000);
    return () => clearInterval(id);
  }, [timerRunning]);

  const commitChange = useCallback(
    (next: {
      letters: string;
      checks?: number;
      reveals?: number;
      wrong?: Set<number>;
      revealed?: Set<number>;
      clear?: boolean;
    }) => {
      if (!puzzle) return;
      noteActivity();
      changeVersionRef.current += 1;

      const nextChecks = next.checks ?? checks;
      const nextReveals = next.reveals ?? reveals;
      const nextRevealedSet = next.revealed ?? revealedCells;
      const nextRevealedStr = revealedStringFromSet(puzzle.grid, nextRevealedSet);
      const solvedNow = !solvedAt && !next.clear && isSolved(puzzle.grid, next.letters);
      const nowIso = new Date().toISOString();
      const nextSolvedAt = solvedAt ?? (solvedNow ? nowIso : null);

      if (next.clear) {
        pendingClearRef.current = true;
      }

      setLetters(next.letters);
      if (next.checks !== undefined) setChecks(nextChecks);
      if (next.reveals !== undefined) setReveals(nextReveals);
      if (next.wrong !== undefined) setWrongCells(next.wrong);
      if (next.revealed !== undefined) setRevealedCells(nextRevealedSet);
      if (solvedNow) setSolvedAt(nextSolvedAt);

      latestStateRef.current = {
        puzzleId: puzzle.id,
        letters: next.letters,
        revealed: nextRevealedStr,
        seconds,
        checks: nextChecks,
        reveals: nextReveals,
        solvedAt: nextSolvedAt,
        changedAt: nowIso,
      };
      if (accountIdRef.current) {
        writeLocalProgress(accountIdRef.current, puzzle.id, {
          letters: next.letters,
          revealed: nextRevealedStr,
          seconds,
          checks: nextChecks,
          reveals: nextReveals,
          solvedAt: nextSolvedAt,
          changedAt: nowIso,
          pendingClear: pendingClearRef.current,
        });
      }
      scheduleSave(solvedNow);
    },
    [puzzle, noteActivity, checks, reveals, revealedCells, solvedAt, seconds, scheduleSave],
  );

  const handleLetter = useCallback(
    (rawLetter: string) => {
      if (!puzzle || !selection || solved) return;
      const ch = rawLetter.toUpperCase();
      if (!/^[A-Z]$/.test(ch)) return;
      const idx = selection.row * puzzle.size + selection.col;
      const wasEmpty = letters[idx] === ".";
      const nextLetters = replaceCharAt(letters, idx, ch);
      const nextWrong = new Set(wrongCells);
      nextWrong.delete(idx);

      commitChange({ letters: nextLetters, wrong: nextWrong });
      setSelection(nextCellAfterType(puzzle, selection, nextLetters, wasEmpty));
    },
    [puzzle, selection, solved, letters, wrongCells, commitChange],
  );

  const handleBackspace = useCallback(() => {
    if (!puzzle || !selection || solved) return;
    noteActivity();
    const step = stepBackspace(puzzle, selection, letters);
    setSelection(step.selection);
    if (step.clearIndex !== null && letters[step.clearIndex] !== ".") {
      const nextLetters = replaceCharAt(letters, step.clearIndex, ".");
      const nextWrong = new Set(wrongCells);
      nextWrong.delete(step.clearIndex);
      commitChange({ letters: nextLetters, wrong: nextWrong });
    }
  }, [puzzle, selection, solved, noteActivity, letters, wrongCells, commitChange]);

  const handleGridKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!puzzle || !selection || !active) return;
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        noteActivity();
        setSelection(moveByArrow(puzzle.grid, selection, e.key));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        noteActivity();
        setSelection(stepClue(puzzle, selection, e.shiftKey ? -1 : 1));
        return;
      }
      if (e.key === "Tab") {
        // Tab jumps to the next empty square (Shift+Tab the previous one). With no other empty
        // square (a full or solved grid) Tab is left alone, so the keyboard can leave the grid.
        if (solved) return;
        const next = stepEmptyCell(puzzle, selection, letters, e.shiftKey ? -1 : 1);
        if (next === selection) return;
        e.preventDefault();
        noteActivity();
        setSelection(next);
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        noteActivity();
        setSelection(toggleDirection(puzzle.grid, selection));
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        handleBackspace();
        return;
      }
      if (/^[a-zA-Z]$/.test(e.key)) {
        e.preventDefault();
        handleLetter(e.key);
      }
    },
    [puzzle, selection, active, solved, letters, noteActivity, handleBackspace, handleLetter],
  );

  const handleSelectCell = useCallback(
    (row: number, col: number) => {
      if (!puzzle) return;
      noteActivity();
      setSelection((curr) => selectCell(puzzle.grid, curr, row, col));
    },
    [puzzle, noteActivity],
  );

  const handleSelectClue = useCallback(
    (clue: CrosswordClue, direction: CrosswordDirection) => {
      noteActivity();
      setSelection({ row: clue.row, col: clue.col, direction });
      focusGrid();
      // On a phone the clue lists sit below the grid: bring the grid back so the word can be seen.
      boardRef.current?.scrollIntoView({ block: "nearest" });
    },
    [noteActivity, focusGrid],
  );

  const targetIndices = useCallback(
    (scope: "letter" | "word" | "puzzle"): number[] => {
      if (!puzzle) return [];
      const size = puzzle.size;
      if (scope === "letter") {
        if (!selection) return [];
        return [selection.row * size + selection.col];
      }
      if (scope === "word") {
        if (!selection) return [];
        return getWordCells(puzzle.grid, selection.row, selection.col, selection.direction).map(
          (c) => c.row * size + c.col,
        );
      }
      const sol = solutionLetters(puzzle.grid);
      const out: number[] = [];
      for (let i = 0; i < sol.length; i++) {
        if (sol[i] !== "#") out.push(i);
      }
      return out;
    },
    [puzzle, selection],
  );

  const handleCheck = useCallback(
    (scope: "letter" | "word" | "puzzle") => {
      if (!puzzle) return;
      const sol = solutionLetters(puzzle.grid);
      const indices = targetIndices(scope);
      const nextWrong = new Set(wrongCells);
      for (const idx of indices) {
        const ch = letters[idx];
        if (ch && ch !== "." && ch !== "#") {
          if (ch !== sol[idx]) nextWrong.add(idx);
          else nextWrong.delete(idx);
        }
      }
      commitChange({ letters, checks: checks + 1, wrong: nextWrong });
      setMenuOpen(false);
      focusGrid();
    },
    [puzzle, targetIndices, wrongCells, letters, checks, commitChange, focusGrid],
  );

  const handleReveal = useCallback(
    (scope: "letter" | "word" | "puzzle") => {
      if (!puzzle) return;
      const sol = solutionLetters(puzzle.grid);
      const indices = targetIndices(scope);
      let nextLetters = letters;
      const nextWrong = new Set(wrongCells);
      const nextRevealed = new Set(revealedCells);
      let added = 0;
      for (const idx of indices) {
        if (nextLetters[idx] !== sol[idx]) {
          nextLetters = replaceCharAt(nextLetters, idx, sol[idx]);
          nextWrong.delete(idx);
          if (!nextRevealed.has(idx)) {
            nextRevealed.add(idx);
            added++;
          }
        } else {
          nextWrong.delete(idx);
        }
      }
      commitChange({
        letters: nextLetters,
        reveals: reveals + added,
        wrong: nextWrong,
        revealed: nextRevealed,
      });
      setMenuOpen(false);
      focusGrid();
    },
    [puzzle, targetIndices, letters, wrongCells, revealedCells, reveals, commitChange, focusGrid],
  );

  const handleClearPuzzle = useCallback(() => {
    if (!puzzle || solved) return;
    const blank = emptyLetters(puzzle.grid);
    commitChange({
      letters: blank,
      wrong: new Set(),
      revealed: new Set(),
      clear: true,
    });
    setSelection(initialSelection(puzzle, blank));
    setConfirmClear(false);
    setMenuOpen(false);
    focusGrid();
  }, [puzzle, solved, commitChange, focusGrid]);

  const openArchive = useCallback(() => {
    flushSave(false);
    setMenuOpen(false);
    setConfirmClear(false);
    setView("archive");
    void loadList(false);
  }, [flushSave, loadList]);

  const activeClue = useMemo(() => (puzzle ? getActiveClue(puzzle, selection) : null), [puzzle, selection]);
  const showKeyboard = view === "play" && Boolean(puzzle) && !puzzleError;

  return (
    <div
      className={styles.root}
      data-crossword-app=""
      data-compact={compact ? "true" : undefined}
      data-view={view}
      data-tone={isLightChatTheme(theme) ? "light" : "dark"}
    >
      <div className={styles.scrollArea}>
        {listLoading && !puzzle && view === "play" ? (
          <p className={pageStyles.empty} role="status">
            Loading crossword...
          </p>
        ) : listError && !puzzle ? (
          <div className={styles.errorBox} role="alert" data-crossword-error="">
            <p className={pageStyles.error}>{listError}</p>
            <div className={styles.errorActions}>
              <button
                type="button"
                className={pageStyles.primary}
                data-crossword-retry=""
                onClick={() => void loadList(view === "play")}
              >
                Try again
              </button>
            </div>
          </div>
        ) : view === "archive" ? (
          listError ? (
            <div className={styles.errorBox} role="alert" data-crossword-error="">
              <p className={pageStyles.error}>{listError}</p>
              <div className={styles.errorActions}>
                <button
                  type="button"
                  className={pageStyles.primary}
                  data-crossword-retry=""
                  onClick={() => void loadList(false)}
                >
                  Try again
                </button>
              </div>
            </div>
          ) : (
            <CrosswordArchive
              puzzles={puzzles}
              latestPublishedId={latestPublished?.id ?? null}
              onSelectPuzzle={(id) => void loadPuzzle(id)}
              onBackToLatest={() => {
                if (latestPublished) void loadPuzzle(latestPublished.id);
              }}
            />
          )
        ) : puzzleError ? (
          <div className={styles.errorBox} role="alert" data-crossword-error="">
            <p className={pageStyles.error}>{puzzleError}</p>
            <div className={styles.errorActions}>
              <button
                type="button"
                className={pageStyles.primary}
                data-crossword-retry=""
                onClick={() => {
                  const target = activePuzzleIdRef.current ?? latestPublished?.id;
                  if (target) void loadPuzzle(target);
                  else void loadList(true);
                }}
              >
                Try again
              </button>
              {puzzles.length > 0 && (
                <button type="button" className={pageStyles.button} onClick={openArchive}>
                  Archive
                </button>
              )}
            </div>
          </div>
        ) : !puzzle && !puzzleLoading && listLoaded ? (
          <div className={styles.archive}>
            <div className={styles.header}>
              <div className={styles.titleGroup}>
                <h2 className={styles.title}>Crossword</h2>
              </div>
              {puzzles.length > 0 && (
                <div className={styles.headerControls}>
                  <button type="button" className={pageStyles.button} onClick={openArchive}>
                    Archive
                  </button>
                </div>
              )}
            </div>
            <div className={styles.emptyState}>
              <p>The first crossword arrives on Sunday.</p>
            </div>
          </div>
        ) : puzzleLoading && !puzzle ? (
          <p className={pageStyles.empty} role="status">
            Loading puzzle...
          </p>
        ) : puzzle ? (
          <>
            <header className={styles.header}>
              <div className={styles.titleGroup}>
                <h2 className={styles.title}>
                  {puzzle.title}
                  {puzzle.upcoming && <span className={styles.upcomingTag}>Upcoming</span>}
                </h2>
                <p className={styles.subtitle}>{formatPublishDate(puzzle.publishOn)}</p>
              </div>
              <div className={styles.headerControls}>
                <span
                  className={styles.timer}
                  aria-label={`Elapsed time ${formatCrosswordTime(seconds)}${idlePaused && !solved ? ", Paused" : ""}`}
                  data-crossword-timer=""
                  data-paused={idlePaused && !solved ? "true" : undefined}
                >
                  <span>{formatCrosswordTime(seconds)}</span>
                  {idlePaused && !solved && <span className={styles.timerPaused}>Paused</span>}
                </span>

                {/* Nothing left to check, reveal or clear once it is solved. */}
                {!solved && (
                  <div className={styles.menuWrap} ref={menuRef}>
                    <button
                      type="button"
                      className={pageStyles.button}
                      aria-expanded={menuOpen}
                      aria-controls="crossword-tools-panel"
                      data-crossword-menu-btn=""
                      onClick={() => {
                        noteActivity();
                        setMenuOpen((v) => !v);
                        setConfirmClear(false);
                      }}
                    >
                      Check / Reveal
                    </button>
                    {menuOpen && (
                      <div id="crossword-tools-panel" className={styles.menuPanel} data-crossword-menu="">
                        {confirmClear ? (
                          <div className={styles.confirmBox}>
                            <p className={styles.confirmText}>Clear your answers?</p>
                            <div className={styles.confirmActions}>
                              <button
                                type="button"
                                className={pageStyles.primary}
                                data-crossword-confirm-clear=""
                                onClick={handleClearPuzzle}
                              >
                                Clear
                              </button>
                              <button
                                type="button"
                                className={pageStyles.button}
                                onClick={() => setConfirmClear(false)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className={styles.menuGroupLabel}>Check</div>
                            <button type="button" className={styles.menuItem} onClick={() => handleCheck("letter")}>
                              Check letter
                            </button>
                            <button type="button" className={styles.menuItem} onClick={() => handleCheck("word")}>
                              Check word
                            </button>
                            <button type="button" className={styles.menuItem} onClick={() => handleCheck("puzzle")}>
                              Check puzzle
                            </button>
                            <div className={styles.menuDivider} />
                            <div className={styles.menuGroupLabel}>Reveal</div>
                            <button type="button" className={styles.menuItem} onClick={() => handleReveal("letter")}>
                              Reveal letter
                            </button>
                            <button type="button" className={styles.menuItem} onClick={() => handleReveal("word")}>
                              Reveal word
                            </button>
                            <button type="button" className={styles.menuItem} onClick={() => handleReveal("puzzle")}>
                              Reveal puzzle
                            </button>
                            <div className={styles.menuDivider} />
                            <button
                              type="button"
                              className={`${styles.menuItem} ${styles.menuDanger}`}
                              onClick={() => setConfirmClear(true)}
                            >
                              Clear puzzle
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {latestPublished && puzzle.id !== latestPublished.id && (
                  <button
                    type="button"
                    className={pageStyles.quiet}
                    onClick={() => void loadPuzzle(latestPublished.id)}
                  >
                    This week
                  </button>
                )}

                <button
                  type="button"
                  className={pageStyles.button}
                  data-crossword-archive-btn=""
                  onClick={openArchive}
                >
                  Archive
                </button>
              </div>
            </header>

            {solved && (
              <div className={`${styles.banner} ${styles.bannerSolved}`} role="status" data-crossword-solved="">
                <div className={styles.bannerBody}>
                  <p className={styles.bannerHeading}>
                    Solved in {formatCrosswordTime(seconds)}
                    {reveals > 0 ? ` with ${reveals} revealed` : ""}
                  </p>
                  <p className={styles.bannerSub}>
                    Nicely done. Come back next Sunday for a fresh puzzle.
                  </p>
                </div>
                <button type="button" className={pageStyles.primary} onClick={openArchive}>
                  Archive
                </button>
              </div>
            )}

            {fullWithMistakes && (
              <div className={`${styles.banner} ${styles.bannerWarn}`} role="status" data-crossword-mistakes="">
                <div className={styles.bannerBody}>
                  <p className={styles.bannerHeading}>Almost there. Something is not right yet.</p>
                  <p className={styles.bannerSub}>Use Check puzzle to spot any letters that need another look.</p>
                </div>
              </div>
            )}

            <div className={styles.playLayout}>
              <div className={styles.boardColumn} ref={boardRef}>
                <div className={styles.activeClueBar} data-crossword-active-clue="">
                  <button
                    type="button"
                    className={styles.clueNavBtn}
                    aria-label="Previous clue"
                    onClick={() => {
                      if (!selection) return;
                      noteActivity();
                      setSelection(stepClue(puzzle, selection, -1));
                      focusGrid();
                    }}
                  >
                    ‹
                  </button>
                  <p className={styles.activeClueText}>
                    {activeClue && selection ? (
                      <>
                        <span className={styles.activeClueLabel}>
                          {activeClue.num} {selection.direction === "across" ? "Across" : "Down"}:
                        </span>{" "}
                        {activeClue.clue}
                      </>
                    ) : (
                      "Select a square to begin."
                    )}
                  </p>
                  <button
                    type="button"
                    className={styles.clueNavBtn}
                    aria-label="Next clue"
                    onClick={() => {
                      if (!selection) return;
                      noteActivity();
                      setSelection(stepClue(puzzle, selection, 1));
                      focusGrid();
                    }}
                  >
                    ›
                  </button>
                </div>

                <CrosswordGrid
                  puzzle={puzzle}
                  letters={letters}
                  selection={selection}
                  wrongCells={wrongCells}
                  revealedCells={revealedCells}
                  onSelectCell={handleSelectCell}
                  onKeyDown={handleGridKeyDown}
                  focusRequest={focusRequest}
                />
              </div>

              <div className={styles.cluesColumns}>
                <section className={styles.clueSection} aria-label="Across clues">
                  <h3 className={styles.clueHeading}>Across</h3>
                  <ol className={styles.clueList}>
                    {puzzle.across.map((clue) => {
                      const isActive = selection?.direction === "across" && activeClue?.num === clue.num;
                      const filled = isClueFilled(puzzle.grid, letters, clue, "across");
                      return (
                        <li key={`a-${clue.num}`}>
                          <button
                            type="button"
                            className={styles.clueBtn}
                            data-clue={`across-${clue.num}`}
                            data-active={isActive ? "true" : undefined}
                            data-filled={filled ? "true" : undefined}
                            onClick={() => handleSelectClue(clue, "across")}
                          >
                            <span className={styles.clueNum}>{clue.num}</span>
                            <span>{clue.clue}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </section>

                <section className={styles.clueSection} aria-label="Down clues">
                  <h3 className={styles.clueHeading}>Down</h3>
                  <ol className={styles.clueList}>
                    {puzzle.down.map((clue) => {
                      const isActive = selection?.direction === "down" && activeClue?.num === clue.num;
                      const filled = isClueFilled(puzzle.grid, letters, clue, "down");
                      return (
                        <li key={`d-${clue.num}`}>
                          <button
                            type="button"
                            className={styles.clueBtn}
                            data-clue={`down-${clue.num}`}
                            data-active={isActive ? "true" : undefined}
                            data-filled={filled ? "true" : undefined}
                            onClick={() => handleSelectClue(clue, "down")}
                          >
                            <span className={styles.clueNum}>{clue.num}</span>
                            <span>{clue.clue}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {showKeyboard && <CrosswordKeyboard onLetter={handleLetter} onBackspace={handleBackspace} />}
    </div>
  );
}
