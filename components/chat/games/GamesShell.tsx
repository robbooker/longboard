"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ChatLook } from "@/lib/chatTheme";
import { chatReturnPath, withReturnRoom } from "@/lib/games/returnRoom";
import type { ChatRoom } from "@/lib/publicChat";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import styles from "./games.module.css";

/** The frame around every Games page: the member's chat look, the way back, and the page's name. */
export default function GamesShell({ initialTheme, accountId, fontVariableClass, title, back, from, children }: { initialTheme: ChatLook | null; accountId: string; fontVariableClass: string; title: string; back: "chat" | "games"; from: ChatRoom | null; children: ReactNode }) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  return (
    <main className={`${publicStyles.page} ${styles.shell} ${fontVariableClass}`} data-theme={theme} data-palette={palette} data-games-page={title}>
      <div className={styles.inner}>
        <nav className={styles.backNav} aria-label="Games navigation">
          {/* The way back keeps the room the member came from (?from=), so the chat reopens there.
              Into the chat is always a plain link: the chat reads its address as it loads. */}
          {back === "games" ? (
            <Link href={withReturnRoom("/chat/games", from)} className={styles.backLink} data-games-back="games">
              All games
            </Link>
          ) : (
            <a href={chatReturnPath(from)} className={styles.backLink} data-games-back="chat">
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
