import { appOrigin } from "@/lib/chatOrigins";
import type { ChatEntitlements } from "@/lib/chatAccess";

// Mirrors chat_account_can_bring_ai. Chat auth has already verified the paid tier.
export function canBringAi(access: ChatEntitlements) {
  return (
    !access.botRooms &&
    (access.longboard ||
      !!access.shortscoutMember ||
      access.shortscout ||
      ["ss-mastermind", "ic", "bsc-inner-circle"].some((key) => access.member?.includes(key)))
  );
}

/** Whether the /chat/your-bot page and its Profile settings row are open for this viewer. */
export function canOpenYourAiPage(
  auth: { access: ChatEntitlements; apiToken?: boolean; agent?: unknown },
  audience = process.env.BRING_AI_AUDIENCE,
) {
  if (auth.apiToken || auth.agent || auth.access.botRooms) return false;
  if (audience === "admins") return auth.access.admin === true;
  if (audience === "members") return true;
  return false;
}

const CANONICAL_ISSUER = "https://chat.robbooker.com";

/**
 * In production, /api/ai/settings only accepts requests from the app's own addresses.
 * Redirects any other host to https://chat.robbooker.com/chat/your-bot when the feature is on.
 */
export function yourAiCanonicalRedirect(
  host: string | null,
  audience = process.env.BRING_AI_AUDIENCE,
  vercelEnv = process.env.VERCEL_ENV,
  path = "/chat/your-bot",
): string | null {
  if (audience !== "admins" && audience !== "members") return null;
  if (vercelEnv !== "production") return null;
  if (!host) return null;
  const hostname = host.split(",")[0].trim().replace(/:\d+$/, "").toLowerCase();
  if (!hostname || appOrigin(`https://${hostname}`)) return null;
  return `${CANONICAL_ISSUER}${path}`;
}
