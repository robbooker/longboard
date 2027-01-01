import { appOrigin } from "@/lib/chatOrigins";

const DEFAULT_SITE_URL = "https://longboardai.com";
const RESET_PATH = "/onboarding?mode=reset";

/**
 * Where a password-reset email should return to. Only the app's exact
 * addresses return to themselves; Longboard shares this page, so every other origin keeps
 * the configured site URL.
 */
export function passwordResetRedirectTo(currentOrigin: string, siteUrl: string | undefined): string {
  const base = appOrigin(currentOrigin) ?? siteUrl ?? DEFAULT_SITE_URL;
  return `${base}${RESET_PATH}`;
}
