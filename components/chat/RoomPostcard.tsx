import type { Postcard } from "@/lib/postcards/card";
import styles from "./RoomPostcard.module.css";

export function RoomPostcard({
  card,
  createdAt,
  club,
}: {
  club?: string;
  card: Postcard;
  createdAt: string;
}) {
  const posted = new Date(createdAt);
  const timeZone = "America/New_York";
  const time = posted.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const date = posted.toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" }).toUpperCase();
  // One bar on its own compares nothing, so a single stock shows as a large number.
  const alone = card.rows.length === 1 && card.rows[0].bar !== undefined;
  const figures =
    (!club &&
      ["score", "average", "close", "stock-move", "stock-high", "stock-company"].includes(card.kind)) ||
    alone ||
    ["update", "company", "high", "week"].includes(card.kind);
  const max = Math.max(0, ...card.rows.map((r) => r.bar ?? 0));
  return (
    <article
      className={[styles.card, club].filter(Boolean).join(" ")}
      data-club-postcard={club ? card.kind : undefined}
      data-ss-postcard={club ? undefined : card.kind}
    >
      <div className={styles.head}>
        <div>
          <h3>{card.title}</h3>
          <p>{card.sub}</p>
        </div>
        <div className={styles.mail}>
          <span className={styles.stamp} aria-hidden>
            {card.stamp}
          </span>
          <svg
            viewBox="0 0 76 54"
            fill="none"
            stroke="currentColor"
            role="img"
            aria-label={date + " " + time + " ET"}
          >
            <circle cx="26" cy="27" r="24" />
            <circle cx="26" cy="27" r="20" strokeWidth=".7" />
            <path d="M48 17q4-4 9 0M50 24q4-4 8 0M50 31q4-4 8 0M48 38q4-4 9 0" />
            <g textAnchor="middle" fontSize="7" fontWeight="600" fill="currentColor" stroke="none">
              <text x="26" y="25">
                {time}
              </text>
              <text x="26" y="36">
                {date}
              </text>
            </g>
          </svg>
        </div>
      </div>
      {card.description && <p>{card.description}</p>}
      <div className={figures ? styles.figures : styles.list}>
        {card.rows.map(({ label, value, bar, detail }, i) => (
          <div key={i}>
            <span>{label}</span>
            {!figures &&
              (bar !== undefined && max > 0 ? (
                <span>
                  <i style={{ width: (100 * bar) / max + "%" }} />
                </span>
              ) : (
                <span>{detail}</span>
              ))}
            <b
              className={value.startsWith("+") ? styles.up : value.startsWith("−") ? styles.down : undefined}
            >
              {value}
            </b>
          </div>
        ))}
      </div>
      {card.note && <p>{card.note}</p>}
    </article>
  );
}
