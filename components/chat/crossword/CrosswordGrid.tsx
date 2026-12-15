"use client";
import { useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from "react";
import {
  crosswordNumbering,
  getActiveClue,
  getWordCells,
  type CrosswordPuzzle,
  type CrosswordSelection,
} from "@/lib/crossword";
import styles from "./CrosswordApp.module.css";

type CrosswordGridProps = {
  puzzle: CrosswordPuzzle;
  letters: string;
  selection: CrosswordSelection | null;
  wrongCells: ReadonlySet<number>;
  revealedCells: ReadonlySet<number>;
  onSelectCell: (row: number, col: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Goes up by one each time the app wants the keyboard back on the grid (initial fine-pointer open, clue pick, menu item). */
  focusRequest?: number;
};

export default function CrosswordGrid({
  puzzle,
  letters,
  selection,
  wrongCells,
  revealedCells,
  onSelectCell,
  onKeyDown,
  focusRequest = 0,
}: CrosswordGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const numbering = useMemo(() => crosswordNumbering(puzzle.grid), [puzzle.grid]);

  const activeWordKeys = useMemo(() => {
    const set = new Set<string>();
    if (!selection) return set;
    for (const cell of getWordCells(puzzle.grid, selection.row, selection.col, selection.direction)) {
      set.add(`${cell.row},${cell.col}`);
    }
    return set;
  }, [puzzle.grid, selection]);

  const activeClue = useMemo(() => getActiveClue(puzzle, selection), [puzzle, selection]);

  // Start at 0 so a non-zero focusRequest on initial mount (fine-pointer open) focuses the grid,
  // while 0 on mount (touch device or inactive card) does not steal focus.
  const lastFocusRequest = useRef(0);
  useEffect(() => {
    const asked = lastFocusRequest.current !== focusRequest;
    lastFocusRequest.current = focusRequest;
    if (!selection || !gridRef.current) return;
    if (!asked && !gridRef.current.contains(document.activeElement)) return;
    const key = `${selection.row},${selection.col}`;
    cellRefs.current[key]?.focus({ preventScroll: true });
  }, [selection, focusRequest]);

  const directionLabel = selection?.direction === "down" ? "Down" : "Across";

  return (
    <div className={styles.gridWrap} onKeyDown={onKeyDown} ref={gridRef}>
      <div
        className={styles.grid}
        role="grid"
        aria-label={`${puzzle.title} crossword grid`}
        data-crossword-grid=""
        style={{ "--cw-size": puzzle.size } as CSSProperties}
      >
        {puzzle.grid.map((rowStr, r) => (
          <div key={r} role="row" className={styles.gridRow}>
            {Array.from(rowStr).map((solChar, c) => {
              const idx = r * puzzle.size + c;
              const key = `${r},${c}`;
              if (solChar === "#") {
                return <div key={key} className={styles.cellBlack} aria-hidden="true" data-cell-black="" />;
              }

              const isSelected = selection?.row === r && selection?.col === c;
              const isInWord = activeWordKeys.has(key);
              const isWrong = wrongCells.has(idx);
              const isRevealed = revealedCells.has(idx);
              const num = numbering.cellNumbers[r]?.[c] ?? 0;
              const rawChar = letters[idx];
              const displayChar = rawChar && rawChar !== "." && rawChar !== "#" ? rawChar : "";

              const clueForCell = isInWord && activeClue
                ? activeClue
                : getActiveClue(puzzle, { row: r, col: c, direction: selection?.direction ?? "across" });
              const clueDesc = clueForCell ? `${clueForCell.num} ${directionLabel}` : directionLabel;
              const letterDesc = displayChar ? `letter ${displayChar}` : "blank";
              const stateDesc = `${isWrong ? ", wrong" : ""}${isRevealed ? ", revealed" : ""}`;
              const ariaLabel = `Row ${r + 1}, column ${c + 1}, ${clueDesc}, ${letterDesc}${stateDesc}`;

              const classes = [
                styles.cell,
                isInWord ? styles.cellWord : "",
                isSelected ? styles.cellSelected : "",
                isWrong ? styles.cellWrong : "",
                isRevealed ? styles.cellRevealed : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={key}
                  ref={(el) => {
                    cellRefs.current[key] = el;
                  }}
                  type="button"
                  role="gridcell"
                  className={classes}
                  tabIndex={isSelected ? 0 : -1}
                  aria-label={ariaLabel}
                  aria-selected={isSelected}
                  data-cell={`${r}-${c}`}
                  data-selected={isSelected ? "true" : undefined}
                  data-in-word={isInWord ? "true" : undefined}
                  data-wrong={isWrong ? "true" : undefined}
                  data-revealed={isRevealed ? "true" : undefined}
                  onClick={() => onSelectCell(r, c)}
                >
                  {num > 0 && (
                    <span className={styles.cellNum} aria-hidden="true">
                      {num}
                    </span>
                  )}
                  <span className={styles.cellLetter} aria-hidden="true">
                    {displayChar}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
