"use client";
import styles from "./CrosswordApp.module.css";

const ROWS = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
  ["Z", "X", "C", "V", "B", "N", "M"],
] as const;

type CrosswordKeyboardProps = {
  onLetter: (letter: string) => void;
  onBackspace: () => void;
};

export default function CrosswordKeyboard({ onLetter, onBackspace }: CrosswordKeyboardProps) {
  return (
    <div className={styles.keyboard} role="group" aria-label="Crossword keyboard" data-crossword-keyboard="">
      {ROWS.map((row, rowIndex) => (
        <div key={rowIndex} className={styles.keyRow}>
          {row.map((letter) => (
            <button
              key={letter}
              type="button"
              className={styles.keyBtn}
              data-key={letter}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => onLetter(letter)}
            >
              {letter}
            </button>
          ))}
          {rowIndex === 2 && (
            <button
              type="button"
              className={`${styles.keyBtn} ${styles.keyBack}`}
              aria-label="Backspace"
              data-key="Backspace"
              onPointerDown={(e) => e.preventDefault()}
              onClick={onBackspace}
            >
              ⌫
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
