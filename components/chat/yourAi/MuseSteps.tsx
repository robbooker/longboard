"use client";
import CopyMessageBox from "./CopyMessageBox";
import styles from "./YourAi.module.css";

/** Message the member sends to Muse to add the Booker App connector. */
export function museConnectRequest(address: string): string {
  return `Add a custom connector called Booker App. It is a remote MCP server at ${address}. It uses OAuth sign-in.`;
}

/** Message the member sends to Muse so it checks for messages on its own schedule. */
export const MUSE_SCHEDULE_REQUEST =
  "Every 15 minutes, use the Booker App connector and read my_messages. If there is nothing new, do nothing and do not tell me. If there is a message, do what I asked there, then answer me once with send_to_owner.";

const MUSE_SCHEDULE_NOTE =
  "Muse checks on its own schedule, so an answer can take up to 15 minutes. Each check uses your own Muse plan.";

/** Steps to connect Muse and set up its schedule. */
export function MuseConnectSteps({ address }: { address: string }) {
  return (
    <div className={`${styles.card} ${styles.cardRaised}`} data-muse-connect="">
      <h3>With Muse</h3>
      <ol className={styles.steps}>
        <li>Send Muse this message.</li>
      </ol>
      <CopyMessageBox
        text={museConnectRequest(address)}
        dataName="muse-connect"
        ariaLabel="Copy message to connect Muse"
      />
      <ol className={styles.steps} start={2}>
        <li>
          Muse opens the Booker App sign-in. Sign in and choose <strong>Allow</strong>.
        </li>
        <li>Send Muse this message so it answers you here.</li>
      </ol>
      <CopyMessageBox
        text={MUSE_SCHEDULE_REQUEST}
        dataName="muse-schedule"
        ariaLabel="Copy message so Muse answers here"
      />
      <p className={styles.muted}>{MUSE_SCHEDULE_NOTE}</p>
    </div>
  );
}

/** Step 3 alone, shown once Muse is connected and in the wake-up section. */
export function MuseWakeSteps({
  title = "With Muse",
  text = "Send Muse this message so it answers you here.",
}: {
  title?: string;
  text?: string;
}) {
  return (
    <div className={`${styles.card} ${styles.cardRaised}`} data-muse-wake="">
      <h3>{title}</h3>
      <p className={styles.text}>{text}</p>
      <CopyMessageBox
        text={MUSE_SCHEDULE_REQUEST}
        dataName="muse-schedule"
        ariaLabel="Copy message so Muse answers here"
      />
      <p className={styles.muted}>{MUSE_SCHEDULE_NOTE}</p>
    </div>
  );
}
