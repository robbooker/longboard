"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  cleanLetters,
  emptyLetters,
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
  selectCell,
  solutionLetters,
  stepBackspace,
  stepClue,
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
  revealedCells?: number[];
};

type SaveSnapshot = {
  puzzleId: string;
  letters: string;
  seconds: number;
  checks: number;
  reveals: number;
  solvedAt: string | null;
};

type SaveResponse = {
  seconds?: number;
  checks?: number;
  reveals?: number;
  solvedAt?: string | null;
};

const STORAGE_PREFIX = "lb-crossword-v1:";
const SAVE_DEBOUNCE_MS = 2_000;

function readLocalProgress(puzzleId: string): StoredLocalProgress | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${puzzleId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLocalProgress;
    if (!parsed || typeof parsed !== "object" || typeof parsed.letters !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalProgress(puzzleId: string, progress: StoredLocalProgress): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${puzzleId}`, JSON.stringify(progress));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function replaceCharAt(str: string, index: number, char: string): string {
  return str.slice(0, index) + char + str.slice(index + 1);
}

export default function CrosswordApp({ compact = false, active = true, visible = true }: CrosswordAppProps) {
  // Only for the grid's ink (solid on the light looks, a mid tone on the dark ones); every other
  // colour comes from the chat's own variables.
  const { theme } = useChatTheme();
  const [view, setView] = useState<"play" | "archive">("play");
  const [listLoading, setListLoading] = useState(true);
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

  // Bumped to hand the keyboard back to the grid after a click outside it (a clue, the menu).
  const [focusRequest, setFocusRequest] = useState(0);
  const focusGrid = useCallback(() => setFocusRequest((n) => n + 1), []);

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [tabVisible, setTabVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );

  const menuRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const activePuzzleIdRef = useRef<string | null>(null);
  const latestStateRef = useRef<SaveSnapshot | null>(null);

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

  useEffect(() => {
    if (!puzzle) {
      latestStateRef.current = null;
      return;
    }
    latestStateRef.current = {
      puzzleId: puzzle.id,
      letters,
      seconds,
      checks,
      reveals,
      solvedAt,
    };
  }, [puzzle, letters, seconds, checks, reveals, solvedAt]);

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

  const flushSave = useCallback((keepalive = false) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const snap = latestStateRef.current;
    if (!snap || !dirtyRef.current) return;
    dirtyRef.current = false;
    const payload = JSON.stringify({
      letters: snap.letters,
      seconds: snap.seconds,
      checks: snap.checks,
      reveals: snap.reveals,
    });
    fetch(`/api/chat/crossword/${snap.puzzleId}/progress`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: payload,
      keepalive,
    })
      .then(async (res) => {
        if (!res.ok) {
          dirtyRef.current = true;
          return;
        }
        const data = (await res.json().catch(() => null)) as SaveResponse | null;
        if (data && activePuzzleIdRef.current === snap.puzzleId) {
          if (typeof data.solvedAt === "string" && data.solvedAt) {
            setSolvedAt((prev) => prev ?? data.solvedAt ?? null);
          }
          if (typeof data.seconds === "number" && data.solvedAt) {
            setSeconds(data.seconds);
          }
        }
      })
      .catch(() => {
        dirtyRef.current = true;
      });
  }, []);

  const scheduleSave = useCallback(
    (immediate = false) => {
      dirtyRef.current = true;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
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

  // Flush on page hide / unmount and track document visibility for the timer.
  useEffect(() => {
    const onVis = () => {
      const isVis = document.visibilityState === "visible";
      setTabVisible(isVis);
      if (!isVis) flushSave(true);
    };
    const onPageHide = () => flushSave(true);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      flushSave(true);
    };
  }, [flushSave]);

  // Flush when hidden inside a Quad/Six card or switching to Archive.
  useEffect(() => {
    if (!visible || view === "archive") {
      flushSave(false);
    }
  }, [visible, view, flushSave]);

  // Close tools menu on outside click or Escape.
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
      setView("play");
      setMenuOpen(false);
      setConfirmClear(false);
      setPuzzleLoading(true);
      setPuzzleError("");
      activePuzzleIdRef.current = id;
      // Opening a different puzzle: take the old one off the screen while the new one loads, so
      // the wrong grid is never shown (or typed into) under the new choice.
      setPuzzle((prev) => (prev && prev.id === id ? prev : null));

      try {
        const res = await fetch(`/api/chat/crossword/${id}`, { cache: "no-store" });
        if (!res.ok) throw new Error("Could not load this crossword. Try again shortly.");
        const data = (await res.json()) as CrosswordDetailResponse;
        if (activePuzzleIdRef.current !== id) return;

        const local = readLocalProgress(id);
        const chosen = pickFurtherProgress(data.puzzle.grid, data.progress, local);

        setPuzzle(data.puzzle);
        setLetters(chosen.letters);
        setSeconds(chosen.seconds);
        setChecks(chosen.checks);
        setReveals(chosen.reveals);
        setSolvedAt(chosen.solvedAt);
        setSelection(initialSelection(data.puzzle));
        setWrongCells(new Set());
        const savedRevealed = new Set<number>(
          Array.isArray(local?.revealedCells)
            ? local.revealedCells.filter((n) => typeof n === "number" && Number.isInteger(n))
            : [],
        );
        setRevealedCells(savedRevealed);

        writeLocalProgress(id, { ...chosen, revealedCells: [...savedRevealed] });

        // If local was ahead of server, sync server right away.
        const serverLetters = data.progress ? cleanLetters(data.puzzle.grid, data.progress.letters) : null;
        const localAhead =
          !data.progress ||
          chosen.letters !== serverLetters ||
          chosen.seconds > data.progress.seconds ||
          chosen.checks > data.progress.checks ||
          chosen.reveals > data.progress.reveals;
        if (localAhead && (chosen.letters !== emptyLetters(data.puzzle.grid) || chosen.seconds > 0)) {
          latestStateRef.current = {
            puzzleId: data.puzzle.id,
            letters: chosen.letters,
            seconds: chosen.seconds,
            checks: chosen.checks,
            reveals: chosen.reveals,
            solvedAt: chosen.solvedAt,
          };
          dirtyRef.current = true;
          scheduleSave(false);
        } else {
          dirtyRef.current = false;
        }
      } catch (err) {
        if (activePuzzleIdRef.current === id) {
          setPuzzleError(err instanceof Error ? err.message : "Could not load this crossword.");
        }
      } finally {
        if (activePuzzleIdRef.current === id) {
          setPuzzleLoading(false);
        }
      }
    },
    [flushSave, scheduleSave],
  );

  // Initial load: fetch puzzle list, then open this week's puzzle automatically.
  const loadList = useCallback(
    async (openLatest: boolean) => {
      setListLoading(true);
      setListError("");
      try {
        const res = await fetch("/api/chat/crossword", { cache: "no-store" });
        if (!res.ok) throw new Error("Crossword is unavailable right now.");
        const data = (await res.json()) as { puzzles: CrosswordSummary[] };
        const items = Array.isArray(data.puzzles) ? data.puzzles : [];
        setPuzzles(items);
        if (openLatest) {
          const latest = items.find((p) => !p.upcoming) ?? null;
          if (latest) {
            void loadPuzzle(latest.id);
          } else {
            setPuzzle(null);
          }
        }
      } catch (err) {
        setListError(err instanceof Error ? err.message : "Crossword is unavailable right now.");
      } finally {
        setListLoading(false);
      }
    },
    [loadPuzzle],
  );

  useEffect(() => {
    void loadList(true);
  }, [loadList]);

  // Timer: ticks only while playing an unsolved puzzle that is visible on screen.
  const timerRunning = Boolean(puzzle) && view === "play" && !solved && visible && tabVisible;
  useEffect(() => {
    if (!timerRunning) return;
    const id = setInterval(() => {
      setSeconds((prev) => {
        const next = prev + 1;
        if (latestStateRef.current) {
          latestStateRef.current = { ...latestStateRef.current, seconds: next };
          writeLocalProgress(latestStateRef.current.puzzleId, {
            letters: latestStateRef.current.letters,
            seconds: next,
            checks: latestStateRef.current.checks,
            reveals: latestStateRef.current.reveals,
            solvedAt: latestStateRef.current.solvedAt,
            revealedCells: [...revealedCells],
          });
        }
        return next;
      });
    }, 1_000);
    return () => clearInterval(id);
  }, [timerRunning, revealedCells]);

  const commitChange = useCallback(
    (next: {
      letters: string;
      checks?: number;
      reveals?: number;
      wrong?: Set<number>;
      revealed?: Set<number>;
    }) => {
      if (!puzzle) return;
      const nextChecks = next.checks ?? checks;
      const nextReveals = next.reveals ?? reveals;
      const nextRevealedSet = next.revealed ?? revealedCells;
      const solvedNow = !solvedAt && isSolved(puzzle.grid, next.letters);
      const nextSolvedAt = solvedAt ?? (solvedNow ? new Date().toISOString() : null);

      setLetters(next.letters);
      if (next.checks !== undefined) setChecks(nextChecks);
      if (next.reveals !== undefined) setReveals(nextReveals);
      if (next.wrong !== undefined) setWrongCells(next.wrong);
      if (next.revealed !== undefined) setRevealedCells(nextRevealedSet);
      if (solvedNow) setSolvedAt(nextSolvedAt);

      latestStateRef.current = {
        puzzleId: puzzle.id,
        letters: next.letters,
        seconds,
        checks: nextChecks,
        reveals: nextReveals,
        solvedAt: nextSolvedAt,
      };
      writeLocalProgress(puzzle.id, {
        letters: next.letters,
        seconds,
        checks: nextChecks,
        reveals: nextReveals,
        solvedAt: nextSolvedAt,
        revealedCells: [...nextRevealedSet],
      });
      scheduleSave(solvedNow);
    },
    [puzzle, checks, reveals, revealedCells, solvedAt, seconds, scheduleSave],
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
    const step = stepBackspace(puzzle, selection, letters);
    setSelection(step.selection);
    if (step.clearIndex !== null && letters[step.clearIndex] !== ".") {
      const nextLetters = replaceCharAt(letters, step.clearIndex, ".");
      const nextWrong = new Set(wrongCells);
      nextWrong.delete(step.clearIndex);
      commitChange({ letters: nextLetters, wrong: nextWrong });
    }
  }, [puzzle, selection, solved, letters, wrongCells, commitChange]);

  const handleGridKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!puzzle || !selection || !active) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        setSelection(moveByArrow(puzzle.grid, selection, e.key));
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        setSelection(stepClue(puzzle, selection, e.shiftKey ? -1 : 1));
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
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
    [puzzle, selection, active, handleBackspace, handleLetter],
  );

  const handleSelectCell = useCallback(
    (row: number, col: number) => {
      if (!puzzle) return;
      setSelection((curr) => selectCell(puzzle.grid, curr, row, col));
    },
    [puzzle],
  );

  const handleSelectClue = useCallback((clue: CrosswordClue, direction: CrosswordDirection) => {
    setSelection({ row: clue.row, col: clue.col, direction });
    focusGrid();
    // On a phone the clue lists sit below the grid: bring the grid back so the word can be seen.
    boardRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusGrid]);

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
    if (!puzzle) return;
    const blank = emptyLetters(puzzle.grid);
    commitChange({
      letters: blank,
      wrong: new Set(),
      revealed: new Set(),
    });
    setSelection(initialSelection(puzzle));
    setConfirmClear(false);
    setMenuOpen(false);
    focusGrid();
  }, [puzzle, commitChange, focusGrid]);

  const openArchive = useCallback(() => {
    flushSave(false);
    setMenuOpen(false);
    setConfirmClear(false);
    setView("archive");
    void loadList(false);
  }, [flushSave, loadList]);

  const activeClue = useMemo(() => (puzzle ? getActiveClue(puzzle, selection) : null), [puzzle, selection]);

  return (
    <div
      className={styles.root}
      data-crossword-app=""
      data-compact={compact ? "true" : undefined}
      data-view={view}
      data-tone={isLightChatTheme(theme) ? "light" : "dark"}
    >
      {listLoading && !puzzle && view === "play" ? (
        <p className={pageStyles.empty} role="status">
          Loading crossword...
        </p>
      ) : listError && !puzzle && view === "play" ? (
        <p className={pageStyles.error} role="alert">
          {listError}
        </p>
      ) : view === "archive" ? (
        <CrosswordArchive
          puzzles={puzzles}
          latestPublishedId={latestPublished?.id ?? null}
          onSelectPuzzle={(id) => void loadPuzzle(id)}
          onBackToLatest={() => {
            if (latestPublished) void loadPuzzle(latestPublished.id);
          }}
        />
      ) : !puzzle && !puzzleLoading ? (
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
      ) : puzzleError ? (
        <div>
          <p className={pageStyles.error} role="alert">
            {puzzleError}
          </p>
          <button type="button" className={pageStyles.button} onClick={openArchive}>
            Archive
          </button>
        </div>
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
              <span className={styles.timer} aria-label={`Elapsed time ${formatCrosswordTime(seconds)}`} data-crossword-timer="">
                {formatCrosswordTime(seconds)}
              </span>

              {/* Nothing left to check, reveal or clear once it is solved. */}
              {!solved && <div className={styles.menuWrap} ref={menuRef}>
                <button
                  type="button"
                  className={pageStyles.button}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  data-crossword-menu-btn=""
                  onClick={() => {
                    setMenuOpen((v) => !v);
                    setConfirmClear(false);
                  }}
                >
                  Check / Reveal
                </button>
                {menuOpen && (
                  <div className={styles.menuPanel} role="menu" data-crossword-menu="">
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
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleCheck("letter")}>
                          Check letter
                        </button>
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleCheck("word")}>
                          Check word
                        </button>
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleCheck("puzzle")}>
                          Check puzzle
                        </button>
                        <div className={styles.menuDivider} />
                        <div className={styles.menuGroupLabel}>Reveal</div>
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleReveal("letter")}>
                          Reveal letter
                        </button>
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleReveal("word")}>
                          Reveal word
                        </button>
                        <button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleReveal("puzzle")}>
                          Reveal puzzle
                        </button>
                        <div className={styles.menuDivider} />
                        <button
                          type="button"
                          role="menuitem"
                          className={`${styles.menuItem} ${styles.menuDanger}`}
                          onClick={() => setConfirmClear(true)}
                        >
                          Clear puzzle
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>}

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

          <CrosswordKeyboard onLetter={handleLetter} onBackspace={handleBackspace} />
        </>
      ) : null}
    </div>
  );
}
