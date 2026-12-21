"use client";
// Last resort for the chat routes (/chat, /chat/quad, /chat/six, ...): a crash that no panel
// boundary caught lands here instead of the framework's blank "Application error" page. It starts
// nothing by itself and promises nothing about what was already on its way: an order or a locate
// sent just before the crash may still have gone through. Reload only: drawing the page again
// cannot fix a failure on the server.
import { useEffect, useState } from "react";
import { CHAT_THEME_KEY, resolveChatTheme } from "@/lib/chatTheme";
import { reportPanelError } from "@/lib/chatPanelErrors";
import publicStyles from "@/components/chat/PublicChat.module.css";
import styles from "./error.module.css";

export default function ChatRouteError({ error }: { error: Error & { digest?: string } }) {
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
        <p>If you just placed an order or accepted a locate, check your open orders in TradeZero before doing it again.</p>
        <div className={styles.actions}>
          <button type="button" onClick={() => window.location.reload()} data-primary>
            Reload the page
          </button>
        </div>
      </div>
    </main>
  );
}
