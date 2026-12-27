"use client";
import { useEffect, useRef, useState } from "react";
import { GROK_BOT_GUIDE_HREF } from "@/lib/bringAi/yourAiState";
import styles from "./YourAi.module.css";

/** What a member says to Grok Bot to get a wake-up address and key. */
export const GROK_BOT_WAKE_REQUEST =
  "Make a routine called Booker App with a webhook trigger. Each time it runs, use the Booker App connector: read my_messages, do what I asked there, then answer me once with send_to_owner.";

/** Where to click in Grok Bot. The button names are Grok Bot's own. */
export function GrokBotConnectSteps() {
  return (
    <div className={`${styles.card} ${styles.cardRaised}`} data-grok-bot-connect="">
      <h3>With Grok Bot</h3>
      <p className={styles.muted}>Do this part on a computer.</p>
      <ol className={styles.steps}>
        <li>
          Open Grok Bot and choose <strong>Connect apps</strong> on the left.
        </li>
        <li>
          At the bottom, choose <strong>Add a custom connector</strong>.
        </li>
        <li>
          Name it <strong>Booker App</strong>. For Type, choose <strong>Remote HTTPS</strong>. Paste the address into{" "}
          <strong>Server URL</strong>.
        </li>
        <li>
          Choose <strong>Add plugin</strong>, then <strong>Authorize</strong>.
        </li>
        <li>
          Sign in to the Booker App and choose <strong>Allow</strong>. Grok Bot may call itself Cursor there.
        </li>
      </ol>
      <a href={GROK_BOT_GUIDE_HREF} className={`${styles.btn} ${styles.btnSoft}`} data-grok-bot-guide-link="">
        See each step in pictures
      </a>
    </div>
  );
}

/** How to get the wake-up address and key out of Grok Bot, with the words to send it. */
export function GrokBotWakeSteps() {
  const [note, setNote] = useState("");
  const words = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(GROK_BOT_WAKE_REQUEST);
      setNote("Copied.");
      timer.current = setTimeout(() => setNote(""), 2500);
    } catch {
      if (words.current) window.getSelection()?.selectAllChildren(words.current);
      setNote("Text selected. Press Copy on your device.");
    }
  }

  return (
    <div className={`${styles.card} ${styles.cardRaised}`} data-grok-bot-wake="">
      <h3>With Grok Bot</h3>
      <ol className={styles.steps}>
        <li>Send Grok Bot this message.</li>
      </ol>
      <div className={styles.copyRow}>
        <div ref={words} className={styles.wordsBox}>
          {GROK_BOT_WAKE_REQUEST}
        </div>
        <button type="button" className={`${styles.btn} ${styles.btnSoft}`} onClick={copy}>
          Copy message
        </button>
      </div>
      <p className={`${styles.feedbackSlot} ${styles.feedbackStatus}`} role="status">
        {note}
      </p>
      <ol className={styles.steps} start={2}>
        <li>
          Open the new routine and find <strong>Webhook</strong>.
        </li>
        <li>Copy its URL into Wake-up address and its key into Key, then save.</li>
        <li>Skip the header if it shows one. The Booker App adds it for you.</li>
      </ol>
      <p className={styles.muted}>Each answer uses your own Grok Bot plan.</p>
    </div>
  );
}
