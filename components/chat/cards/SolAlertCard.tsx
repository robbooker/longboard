import type { solCardData } from "@/lib/chatSolCard";
import styles from "./cards.module.css";

export default function SolAlertCard({
  alert,
  body,
}: {
  alert: NonNullable<ReturnType<typeof solCardData>>;
  body: string;
}) {
  return (
    <div className={styles.solCard} data-sol-alert={alert.ticker}>
      <span className={styles.solSentence}>{body}</span>
      <div aria-hidden="true">
        <span>SOL Alert</span>
        <span className={styles.solTime}>{alert.time}</span>
      </div>
      <div aria-hidden="true">
        <strong>{alert.ticker}</strong>
        <span className={styles.solTag} data-kind={alert.kind}>
          {alert.kind} signal
        </span>
      </div>
    </div>
  );
}
