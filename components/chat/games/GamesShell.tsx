"use client";

import type { ReactNode } from "react";
import type { ChatLook } from "@/lib/chatTheme";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import styles from "./games.module.css";

/** The frame around every Games page: the member's chat look, the way back, and the page's name. */
export default function GamesShell({ initialTheme, accountId, fontVariableClass, title, back, children }: { initialTheme: ChatLook | null; accountId: string; fontVariableClass: string; title: string; back: "chat" | "games"; children: ReactNode }) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  return (
    <main className={`${publicStyles.page} ${styles.shell} ${fontVariableClass}`} data-theme={theme} data-palette={palette} data-games-page={title}>
      <div className={styles.inner}>
        <nav className={styles.backNav} aria-label="Games navigation">
          {/* Plain links: the chat and each game are pages of their own, loaded fresh. */}
          {back === "games" ? (
            <a href="/chat/games" className={styles.backLink} data-games-back="games">
              All games
            </a>
          ) : (
            <a href="/chat" className={styles.backLink} data-games-back="chat">
              Back to Chat
            </a>
          )}
        </nav>
        <h1 className={styles.title}>{title}</h1>
        {children}
      </div>
    </main>
  );
}
