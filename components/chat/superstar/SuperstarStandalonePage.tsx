"use client";

import Link from "next/link";
import type { ChatLook } from "@/lib/chatTheme";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import SuperstarShorts from "./SuperstarShorts";
import styles from "./SuperstarStandalonePage.module.css";

export default function SuperstarStandalonePage({
  initialTheme,
  accountId,
  fontVariableClass,
}: {
  initialTheme: ChatLook | null;
  accountId: string;
  fontVariableClass: string;
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);

  return (
    <main
      className={`${publicStyles.page} ${styles.standalone} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
    >
      <div className={styles.inner}>
        <nav className={styles.backNav} aria-label="Chat navigation">
          <Link href="/chat" className={styles.backLink}>
            Back to Chat
          </Link>
        </nav>
        <SuperstarShorts />
      </div>
    </main>
  );
}
