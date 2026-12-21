"use client";
// Last resort for the chat routes (/chat, /chat/quad, /chat/six, ...): a crash that no panel
// boundary caught lands here instead of the framework's blank "Application error" page. It starts
// nothing by itself; the member chooses Try again (draw the page again) or Reload.
import { useEffect, useState } from "react";
import { CHAT_THEME_KEY, resolveChatTheme } from "@/lib/chatTheme";
import { reportPanelError } from "@/lib/chatPanelErrors";
import publicStyles from "@/components/chat/PublicChat.module.css";
import styles from "./error.module.css";

export default function ChatRouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [theme, setTheme] = useState("dark");
  useEffect(() => {
    reportPanelError("Chat page", error, { detail: error.digest });
  }, [error]);
  useEffect(() => {
    try {
      setTheme(resolveChatTheme(window.localStorage.getItem(CHAT_THEME_KEY), window.matchMedia("(prefers-color-scheme: light)").matches));
    } catch {}
  }, []);
  return (
    <main className={`${publicStyles.themeScope} ${styles.page}`} data-theme={theme} data-chat-route-error>
      <div className={styles.card} role="alert">
        <h1>The chat had a problem.</h1>
        <p>Nothing was sent or changed. Try again, or reload the page.</p>
        <div className={styles.actions}>
          <button type="button" onClick={() => reset()}>
            Try again
          </button>
          <button type="button" onClick={() => window.location.reload()} data-primary>
            Reload
          </button>
        </div>
      </div>
    </main>
  );
}
