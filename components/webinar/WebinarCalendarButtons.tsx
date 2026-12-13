"use client";

import { useEffect, useMemo, useState } from "react";
import { buildWebinarCalendarLinks } from "@/lib/webinar/calendarLinks";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";
import styles from "./WebinarCalendarButtons.module.css";

type CalendarConfig = Pick<WebinarConfig, "title" | "startsAtIso" | "durationMinutes" | "watchPath">;

export default function WebinarCalendarButtons({
  config,
  variant = "light",
}: {
  config: CalendarConfig;
  variant?: "light" | "dark";
}) {
  const [origin, setOrigin] = useState("https://chat.robbooker.com");

  useEffect(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const links = useMemo(() => {
    const watchUrl = `${origin.replace(/\/+$/, "")}${config.watchPath}`;
    return buildWebinarCalendarLinks(config, watchUrl);
  }, [config, origin]);

  if (!links) return null;

  return (
    <div
      className={`${styles.group} ${variant === "dark" ? styles.dark : styles.light}`}
      role="group"
      aria-label="Add to your calendar"
    >
      <p className={styles.heading}>Add it to your calendar</p>
      <div className={styles.buttons}>
        <a href={links.file} className={styles.link} data-calendar="apple">
          Apple
        </a>
        <a
          href={links.google}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.link}
          data-calendar="google"
        >
          Google
        </a>
        <a
          href={links.outlook}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.link}
          data-calendar="outlook"
        >
          Outlook
        </a>
        <a href={links.file} className={styles.link} data-calendar="other">
          Other
        </a>
      </div>
    </div>
  );
}
