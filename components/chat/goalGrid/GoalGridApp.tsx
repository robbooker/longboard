"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatLook } from "@/lib/chatTheme";
import {
  GOAL_GRID_CELLS,
  GOAL_GRID_CENTRE,
  addGoalGridAction,
  addGoalGridArea,
  emptyGoalGrid,
  goalGridActionCounts,
  goalGridActionPosition,
  goalGridAreaBlock,
  goalGridFilledCount,
  goalGridIsEmpty,
  replaceGoalGridCell,
  setGoalGridCellText,
  toggleGoalGridDone,
  type GoalGridCell,
} from "@/lib/goalGrid/model";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import GoalGridIntro, { dismissGoalGridIntro, goalGridIntroDismissed } from "./GoalGridIntro";
import GoalGridBoard, { GoalGridMinimap, goalGridAreaLabel } from "./GoalGridBoard";
import GoalGridTips, { type GoalGridAddResult } from "./GoalGridTips";
import { useGoalGridSave, type GoalGridSaveState } from "./useGoalGridSave";
import styles from "./goalGrid.module.css";

/** At this width and under, the whole 9x9 is too small to type in: the page opens on one block. */
const SMALL_SCREEN = "(max-width: 640px)";
const FLASH_MS = 2_400;

const SAVE_TEXT: Record<GoalGridSaveState, string> = {
  saved: "Saved",
  saving: "Saving...",
  retrying: "Not saved, retrying",
  stopped: "Not saved. Copy anything you need, then refresh the page.",
  off: "Your saved grid could not be loaded, so nothing typed here is saved. Refresh the page to try again.",
};

/** Where a cell shows in the 9x9: an area's name is in two places. */
function cellKeys(cell: GoalGridCell): string[] {
  if (cell.kind === "goal") return [`${GOAL_GRID_CENTRE}-${GOAL_GRID_CENTRE}`];
  if (cell.kind === "area") return [`${GOAL_GRID_CENTRE}-${goalGridActionPosition(cell.area)}`, `${goalGridAreaBlock(cell.area)}-${GOAL_GRID_CENTRE}`];
  return [`${goalGridAreaBlock(cell.area)}-${goalGridActionPosition(cell.action)}`];
}

type Props = { initialTheme: ChatLook | null; accountId: string; fontVariableClass: string; initialGrid: ReturnType<typeof emptyGoalGrid>; canSave: boolean; tipsOn: boolean };

/** The Goal Grid page: the grid on the left and Tips on the right; on a phone, two tabs. */
export default function GoalGridApp({ initialTheme, accountId, fontVariableClass, initialGrid, canSave, tipsOn }: Props) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const { grid, state, change, current } = useGoalGridSave(initialGrid, canSave);
  const [tab, setTab] = useState<"grid" | "tips">("grid");
  const [zoom, setZoom] = useState<number | null>(null);
  const [small, setSmall] = useState(false);
  const [area, setArea] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [flash, setFlash] = useState<string[]>([]);
  // "How it works": opens by itself on an empty grid until the member puts it away (GoalGridIntro.tsx).
  const [intro, setIntro] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // A phone opens on the centre block; a wider screen on the whole grid. Either can switch.
  useEffect(() => {
    const query = window.matchMedia(SMALL_SCREEN);
    const apply = () => {
      setSmall(query.matches);
      if (query.matches) setZoom((now) => now ?? GOAL_GRID_CENTRE);
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  // Decided once, when the page opens: a grid with nothing in it, and an introduction not put away.
  useEffect(() => {
    if (goalGridIsEmpty(initialGrid) && !goalGridIntroDismissed(accountId)) setIntro(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const closeIntro = () => {
    setIntro(false);
    dismissGoalGridIntro(accountId);
  };

  const onText = useCallback((cell: GoalGridCell, text: string) => change((now) => setGoalGridCellText(now, cell, text)), [change]);
  const onDone = useCallback((inArea: number, action: number) => change((now) => toggleGoalGridDone(now, inArea, action)), [change]);
  const onFocusCell = useCallback((block: number, cell: GoalGridCell) => {
    if (cell.kind !== "goal") setArea(cell.area);
    setZoom((now) => (now === null ? now : block));
  }, []);
  const onZoom = useCallback((block: number) => {
    setZoom(block);
    if (block !== GOAL_GRID_CENTRE) setArea(block < GOAL_GRID_CENTRE ? block : block - 1);
  }, []);

  const light = (cell: GoalGridCell) => {
    setFlash(cellKeys(cell));
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash([]), FLASH_MS);
  };
  const whereOf = (cell: GoalGridCell) => (cell.kind === "area" ? `Added as area ${cell.area + 1}` : cell.kind === "action" ? `Added to ${goalGridAreaLabel(current(), cell.area)}` : "Added");
  const onAdd = (kind: "areas" | "actions", inArea: number | null, text: string): GoalGridAddResult => {
    // Read from the grid as it is this instant, so two quick clicks fill two cells.
    const added = kind === "areas" ? addGoalGridArea(current(), text) : inArea === null ? null : addGoalGridAction(current(), inArea, text);
    if (!added) return { added: false };
    change(added.grid);
    light(added.cell);
    return { added: true, where: whereOf(added.cell) };
  };
  const onReplace = (cell: GoalGridCell, text: string) => {
    change((now) => replaceGoalGridCell(now, cell, text));
    light(cell);
    return whereOf(cell).replace(/^Added/, "Replaced");
  };
  const startOver = () => {
    setConfirming(false);
    change(emptyGoalGrid());
    setArea(null);
  };

  const filled = goalGridFilledCount(grid);
  const actions = goalGridActionCounts(grid);
  const overview = small && zoom === null;

  return (
    <main className={`${publicStyles.page} ${styles.shell} ${fontVariableClass}`} data-theme={theme} data-palette={palette} data-goal-grid data-tab={tab}>
      <div className={styles.inner}>
        <nav className={styles.backNav} aria-label="Goal Grid navigation">
          <a href="/chat" className={styles.backLink}>
            Back to Chat
          </a>
        </nav>
        <header className={styles.top}>
          <div>
            <h1 className={styles.title}>Goal Grid</h1>
            <p className={styles.sub}>1 goal in the middle, 8 areas around it, 8 actions around each area.</p>
          </div>
          <p className={styles.tally} aria-live="polite" data-goal-progress={filled}>
            <b>{filled}</b>
            <span>
              of {GOAL_GRID_CELLS} cells filled
              {actions.written > 0 && (
                <>
                  <br />
                  {actions.done} of {actions.written} {actions.written === 1 ? "action" : "actions"} done
                </>
              )}
            </span>
          </p>
        </header>

        <div className={styles.tabs} role="group" aria-label="Show">
          <button type="button" aria-pressed={tab === "grid"} data-goal-tab="grid" onClick={() => setTab("grid")}>
            Grid
          </button>
          <button type="button" aria-pressed={tab === "tips"} data-goal-tab="tips" onClick={() => setTab("tips")}>
            Tips
          </button>
        </div>

        <div className={styles.panes}>
          <section className={styles.gridPane} data-goal-pane="grid" aria-label="Grid">
            <div className={styles.tools} data-goal-tools>
              <button type="button" className={styles.button} aria-pressed={zoom !== null} data-goal-zoom onClick={() => setZoom((now) => (now === null ? (area === null ? GOAL_GRID_CENTRE : goalGridAreaBlock(area)) : null))}>
                {zoom === null ? "Zoom into one block" : "Show the whole grid"}
              </button>
              <button type="button" className={styles.button} data-goal-print onClick={() => window.print()}>
                Print
              </button>
              {!confirming ? (
                <button type="button" className={`${styles.button} ${styles.quiet}`} disabled={goalGridIsEmpty(grid)} data-goal-clear onClick={() => setConfirming(true)}>
                  Start over
                </button>
              ) : (
                <>
                  <button type="button" className={`${styles.button} ${styles.warn}`} data-goal-clear-yes onClick={startOver}>
                    Yes, clear all 81 cells
                  </button>
                  <button type="button" className={styles.button} data-goal-clear-no onClick={() => setConfirming(false)}>
                    Keep my grid
                  </button>
                </>
              )}
              <button type="button" className={`${styles.button} ${styles.quiet}`} aria-expanded={intro} aria-controls="goal-grid-intro" data-goal-intro-open onClick={() => (intro ? closeIntro() : setIntro(true))}>
                How it works
              </button>
              <span className={styles.status} role="status" data-goal-save={state}>
                {SAVE_TEXT[state]}
              </span>
            </div>
            {intro && <GoalGridIntro id="goal-grid-intro" onClose={closeIntro} />}

            {zoom !== null && <GoalGridMinimap grid={grid} zoom={zoom} onZoom={onZoom} />}
            <GoalGridBoard grid={grid} zoom={zoom} overview={overview} flash={flash} onText={onText} onDone={onDone} onZoom={onZoom} onFocusCell={onFocusCell} />
            <p className={styles.hint}>{overview ? "Tap a block to zoom into it." : small ? "Pick a block above to move around the grid. The round mark on an action marks it done." : "Arrow keys move between cells. Enter goes to the next cell. The round mark on an action marks it done."}</p>
          </section>

          <aside className={styles.tipsPane} data-goal-pane="tips" aria-label="Tips">
            <GoalGridTips grid={grid} tipsOn={tipsOn} area={area} onArea={setArea} current={current} onAdd={onAdd} onReplace={onReplace} />
          </aside>
        </div>
      </div>
    </main>
  );
}
