"use client";
import { memo, useCallback, useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { GOAL_GRID_CELL_MAX, GOAL_GRID_CENTRE, goalGridActionCounts, goalGridCellAt, goalGridCellText, goalGridFilled, moveInGoalGrid, type GoalGrid, type GoalGridCell, type GoalGridMove } from "@/lib/goalGrid/model";
import styles from "./goalGrid.module.css";

const NINE = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const cellKey = (block: number, pos: number) => `${block}-${pos}`;
const ARROWS: Record<string, GoalGridMove> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** An area's name, or "Area 3" while it has none. */
export const goalGridAreaLabel = (grid: GoalGrid, area: number) => grid.areas[area].name.trim() || `Area ${area + 1}`;

type CellProps = {
  block: number;
  pos: number;
  cell: GoalGridCell;
  text: string;
  done: boolean;
  label: string;
  placeholder: string;
  flash: boolean;
  locked: boolean;
  register: (key: string, element: HTMLTextAreaElement | null) => void;
  onText: (cell: GoalGridCell, text: string) => void;
  onDone: (area: number, action: number) => void;
  onMove: (block: number, pos: number, move: GoalGridMove) => void;
  onFocusCell: (block: number, cell: GoalGridCell) => void;
};

const Cell = memo(function Cell({ block, pos, cell, text, done, label, placeholder, flash, locked, register, onText, onDone, onMove, onFocusCell }: CellProps) {
  const key = cellKey(block, pos);
  const filled = goalGridFilled(text);
  const kind = cell.kind === "goal" ? "goal" : cell.kind === "action" ? "action" : block === GOAL_GRID_CENTRE ? "ring" : "anchor";
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if ((event.ctrlKey || event.metaKey) && cell.kind === "action") onDone(cell.area, cell.action);
      else onMove(block, pos, event.shiftKey ? "previous" : "next");
      return;
    }
    if (event.key === "Escape") return event.currentTarget.blur();
    const move = ARROWS[event.key];
    if (!move || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const field = event.currentTarget;
    // Left and right move the caret through the text first, and leave the cell only from its ends.
    if (move === "left" && (field.selectionStart !== 0 || field.selectionEnd !== 0)) return;
    if (move === "right" && (field.selectionStart !== field.value.length || field.selectionEnd !== field.value.length)) return;
    event.preventDefault();
    onMove(block, pos, move);
  };
  // The text sits in the middle of its cell, so a click above or below it still lands in the cell.
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    event.currentTarget.querySelector("textarea")?.focus();
  };
  return (
    <div className={styles.cell} data-kind={kind} data-done={done || undefined} data-filled={filled || undefined} data-flash={flash || undefined} onMouseDown={onMouseDown}>
      <textarea
        ref={(element) => register(key, element)}
        data-goal-cell={key}
        rows={1}
        maxLength={GOAL_GRID_CELL_MAX}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        readOnly={locked}
        tabIndex={locked ? -1 : undefined}
        spellCheck
        onChange={(event) => onText(cell, event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => onFocusCell(block, cell)}
      />
      {cell.kind === "action" && filled && !locked && (
        <button type="button" className={styles.doneMark} aria-pressed={done} aria-label={done ? `Done: ${text.trim()}. Mark as not done` : `Mark done: ${text.trim()}`} title={done ? "Done. Click to undo" : "Mark done"} data-goal-done={key} onClick={() => onDone(cell.area, cell.action)} />
      )}
    </div>
  );
});

type BoardProps = {
  grid: GoalGrid;
  /** The one block on show, or null for the whole grid. */
  zoom: number | null;
  /** A small screen showing the whole grid: too small to type in, so a tap on a block zooms into it. */
  overview: boolean;
  /** Cells just filled from a tip, lit for a moment. */
  flash: readonly string[];
  onText: (cell: GoalGridCell, text: string) => void;
  onDone: (area: number, action: number) => void;
  onZoom: (block: number) => void;
  onFocusCell: (block: number, cell: GoalGridCell) => void;
};

/** The 9x9: nine blocks of nine cells. All nine blocks are always in the page (print shows them all); zoom hides eight. */
export default function GoalGridBoard({ grid, zoom, overview, flash, onText, onDone, onZoom, onFocusCell }: BoardProps) {
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  const wanted = useRef<string | null>(null);
  const zoomRef = useRef(zoom);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  const register = useCallback((key: string, element: HTMLTextAreaElement | null) => {
    if (element) fields.current.set(key, element);
    else fields.current.delete(key);
  }, []);
  const focusCell = useCallback(
    (block: number, pos: number) => {
      const key = cellKey(block, pos);
      // A cell in a hidden block cannot take the cursor: show its block first, then go to it.
      if (zoomRef.current !== null && zoomRef.current !== block) {
        wanted.current = key;
        onZoom(block);
        return;
      }
      const field = fields.current.get(key);
      field?.focus();
      field?.select();
    },
    [onZoom],
  );
  useEffect(() => {
    if (!wanted.current) return;
    const field = fields.current.get(wanted.current);
    wanted.current = null;
    field?.focus();
    field?.select();
  }, [zoom]);
  const onMove = useCallback(
    (block: number, pos: number, move: GoalGridMove) => {
      const to = moveInGoalGrid(block, pos, move);
      if (to.block !== block || to.pos !== pos) focusCell(to.block, to.pos);
    },
    [focusCell],
  );
  return (
    <div className={styles.board} data-goal-board data-zoom={zoom ?? undefined} data-overview={overview || undefined} role="group" aria-label="Goal grid">
      {NINE.map((block) => {
        const area = block === GOAL_GRID_CENTRE ? null : block < GOAL_GRID_CENTRE ? block : block - 1;
        const name = area === null ? "the centre: your goal and its eight areas" : goalGridAreaLabel(grid, area);
        return (
          <div key={block} className={styles.block} data-goal-block={block} data-active={zoom === block || undefined} role="group" aria-label={area === null ? "Centre block: the goal and its eight areas" : `${name}: its eight actions`}>
            {NINE.map((pos) => {
              const cell = goalGridCellAt(block, pos) as GoalGridCell;
              const text = goalGridCellText(grid, cell);
              const label =
                cell.kind === "goal" ? "Main goal" : cell.kind === "area" ? (block === GOAL_GRID_CENTRE ? `Area ${cell.area + 1}` : `Area ${cell.area + 1}, in its own block`) : `Action ${cell.action + 1} for ${goalGridAreaLabel(grid, cell.area)}`;
              const placeholder = cell.kind === "goal" ? "Main goal" : cell.kind === "area" ? `Area ${cell.area + 1}` : "Action";
              return (
                <Cell
                  key={pos}
                  block={block}
                  pos={pos}
                  cell={cell}
                  text={text}
                  done={cell.kind === "action" && grid.areas[cell.area].actions[cell.action].d}
                  label={label}
                  placeholder={placeholder}
                  flash={flash.includes(cellKey(block, pos))}
                  locked={overview}
                  register={register}
                  onText={onText}
                  onDone={onDone}
                  onMove={onMove}
                  onFocusCell={onFocusCell}
                />
              );
            })}
            {overview && <button type="button" className={styles.blockOpen} aria-label={`Zoom into ${name}`} data-goal-open={block} onClick={() => onZoom(block)} />}
          </div>
        );
      })}
    </div>
  );
}

/** The nine blocks as nine buttons, shown while one block is zoomed: where you are and where else to go. */
export function GoalGridMinimap({ grid, zoom, onZoom }: { grid: GoalGrid; zoom: number; onZoom: (block: number) => void }) {
  return (
    <nav className={styles.minimap} aria-label="Blocks" data-goal-minimap>
      {NINE.map((block) => {
        const area = block === GOAL_GRID_CENTRE ? null : block < GOAL_GRID_CENTRE ? block : block - 1;
        const counts = area === null ? null : goalGridActionCounts(grid, area);
        return (
          <button key={block} type="button" aria-current={block === zoom ? "true" : undefined} data-centre={area === null || undefined} data-goal-map={block} onClick={() => onZoom(block)}>
            <span>{area === null ? grid.goal.trim() || "Goal" : goalGridAreaLabel(grid, area)}</span>
            <small>{counts ? `${counts.done}/${counts.written}` : "centre"}</small>
          </button>
        );
      })}
    </nav>
  );
}
