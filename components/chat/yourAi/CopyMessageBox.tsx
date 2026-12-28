"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./YourAi.module.css";

type Props = {
  text: string;
  buttonLabel?: string;
  ariaLabel?: string;
  dataName?: string;
};

/** A message the member can copy into their bot app, with clipboard copy and a select-all fallback. */
export default function CopyMessageBox({ text, buttonLabel = "Copy message", ariaLabel, dataName }: Props) {
  const [note, setNote] = useState("");
  const words = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setNote("Copied.");
      timer.current = setTimeout(() => setNote(""), 2500);
    } catch {
      if (words.current) window.getSelection()?.selectAllChildren(words.current);
      setNote("Text selected. Press Copy on your device.");
    }
  }

  return (
    <>
      <div className={styles.copyRow} data-copy-message={dataName}>
        <div ref={words} className={styles.wordsBox}>
          {text}
        </div>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnSoft}`}
          aria-label={ariaLabel}
          onClick={copy}
        >
          {buttonLabel}
        </button>
      </div>
      <p className={`${styles.feedbackSlot} ${styles.feedbackStatus}`} role="status">
        {note}
      </p>
    </>
  );
}
