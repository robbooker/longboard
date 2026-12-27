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

/** Whether the /chat/your-ai page and its Profile settings row are open for this viewer. */
export function canOpenYourAiPage(
  auth: { access: ChatEntitlements; apiToken?: boolean; agent?: unknown },
  audience = process.env.BRING_AI_AUDIENCE,
) {
  if (auth.apiToken || auth.agent || auth.access.botRooms) return false;
  if (audience === "admins") return auth.access.admin === true;
  if (audience === "members") return true;
  return false;
}
