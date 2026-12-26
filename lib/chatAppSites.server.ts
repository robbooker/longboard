import "server-only";
import { isChatAppId, type ChatAppId } from "@/lib/chatApps";
import { chatAppsFor, type AppAccessAuth } from "@/lib/chatApps.server";

/**
 * Where an app that is a site of its own lives (lib/chatApps.ts marks such an app with `site`).
 * The address is kept on the server: the browser is only ever given /api/chat/app-site/<app>,
 * which sends a member who has the app on to it and answers 404 to everyone else. So the address
 * is in no file the browser downloads (lib/__tests__/chatPinApps.test.ts checks that).
 */
const APP_SITE_ADDRESS: Partial<Record<ChatAppId, string>> = {
  // The owner's task list.
  tasks: "https://do.robbooker.com",
};

/** The site's address for a member who may use the app right now; null for anyone and anything else. */
export async function appSiteAddressFor(auth: AppAccessAuth, app: unknown): Promise<string | null> {
  if (!isChatAppId(app)) return null;
  const address = APP_SITE_ADDRESS[app];
  if (!address) return null;
  return (await chatAppsFor(auth)).includes(app) ? address : null;
}
