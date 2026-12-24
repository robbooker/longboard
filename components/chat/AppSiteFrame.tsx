"use client";
import { appSite, CHAT_APPS, type ChatAppId } from "@/lib/chatApps";
import { useOptionalSharedChatActivity } from "./ChatActivityContext";
import ChatPins from "./ChatPins";
import styles from "./AppSiteFrame.module.css";

/**
 * An app that is a site of its own (lib/chatApps.ts `site`), on a card, a pane or its page: a slim
 * bar (its name, the usual Pin / Unpin, "Open in new tab") over the site in a frame that fills the
 * rest. Who is offered the app is decided on the server as for every app, and the frame's address
 * is the chat's own link for it, which answers 404 to anyone else; the site keeps its own sign-in.
 * The site runs its scripts, forms and storage, but cannot reach the chat or move this tab, and is
 * not told which chat address it was opened from.
 */
export default function AppSiteFrame({ app }: { app: ChatAppId }) {
  const site = appSite(app);
  // The member, where the chat around this has one (the pin is theirs).
  const memberId = useOptionalSharedChatActivity()?.memberId;
  if (!site) return null;
  const label = CHAT_APPS.find((item) => item.id === app)?.label ?? site.title;
  return (
    <div className={styles.site} data-app-site-view={app}>
      <div className={styles.bar}>
        <span className={styles.name}>{site.title}</span>
        {memberId && <ChatPins key={`pin:${memberId}:page:${app}`} memberId={memberId} target={{ kind: "page", page: app }} label={label} />}
        <a className={styles.open} href={site.href} target="_blank" rel="noopener" data-app-site-open={app}>
          Open in new tab ↗
        </a>
      </div>
      <iframe
        className={styles.frame}
        src={site.href}
        title={site.title}
        loading="lazy"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        data-app-site={app}
      />
    </div>
  );
}
