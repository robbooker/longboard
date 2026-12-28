import styles from "./DirectAiFace.module.css";

/** The picture of a member's own bot: a small robot, so it is never taken for a person. */
export default function DirectAiFace({ px = 24, picture }: { px?: number; picture?: string | null }) {
  return (
    <span
      className={styles.face}
      style={{ width: px, height: px, borderRadius: Math.round(px * 0.3) }}
      aria-hidden="true"
      data-ai-face=""
    >
      {picture && picture !== "robot" ? (
        <span style={{ fontSize: px * 0.7 }}>{picture}</span>
      ) : (
        <svg
          width={Math.round(px * 0.74)}
          height={Math.round(px * 0.74)}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 6.5V3.2M4 11.5v6a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-6a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5zM1.6 12.5v3.6M22.4 12.5v3.6M9.6 16.8h4.8" />
          <circle cx="12" cy="2.6" r="1.1" fill="currentColor" />
          <circle cx="9" cy="12.2" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="15" cy="12.2" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      )}
    </span>
  );
}
