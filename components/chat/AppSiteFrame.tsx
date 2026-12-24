"use client";
import { appSite, type ChatAppId } from "@/lib/chatApps";

/**
 * An app that is a site of its own (lib/chatApps.ts `site`), shown in a frame that fills its card,
 * pane or page. Who is offered the app is decided on the server as for every app; the site keeps
 * its own sign-in. The site runs its scripts, forms and storage, but cannot reach the chat or move
 * this tab, and is not told which chat address it was opened from.
 */
export default function AppSiteFrame({ app }: { app: ChatAppId }) {
  const site = appSite(app);
  if (!site) return null;
  return (
    <iframe
      src={site.href}
      title={site.title}
      loading="lazy"
      referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      data-app-site={app}
      style={{ display: "block", flex: 1, width: "100%", height: "100%", minHeight: 0, border: 0, background: "#fff" }}
    />
  );
}
