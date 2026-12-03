"use client";
// Room picker shown when /chat/studio or /chat/studio/watch is opened without ?room=<slug>.
import Link from "next/link";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import styles from "./Studio.module.css";

export default function StudioRoomPicker({
  mode,
  rooms,
  initialTheme,
  accountId,
  fontVariableClass,
}: {
  mode: "host" | "watch";
  rooms: { slug: ChatRoom; label: string }[];
  initialTheme: ChatLook | null;
  accountId: string;
  fontVariableClass: string;
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const basePath = mode === "host" ? "/chat/studio" : "/chat/studio/watch";

  return (
    <main
      className={`${publicStyles.themeScope} ${styles.pickerPage} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
    >
      <div className={styles.pickerCard}>
        <div className={styles.pickerHeader}>
          <span className={styles.appMark} aria-hidden="true">
            RB
          </span>
          <h1 className={styles.pickerTitle}>
            {mode === "host" ? "Studio — choose a room" : "Studio watch — choose a room"}
          </h1>
        </div>
        <p className={styles.pickerSubtitle}>
          {mode === "host"
            ? "Pick the room you want to go live in. Nothing connects until you start your device check."
            : "Pick the room you want to watch."}
        </p>
        <ul className={styles.pickerList}>
          {rooms.map((room) => (
            <li key={room.slug}>
              <Link href={`${basePath}?room=${room.slug}`} className={styles.pickerLink}>
                <span># {room.label}</span>
                <span className={`${styles.pickerSlug} ${styles.mono}`}>{room.slug}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
