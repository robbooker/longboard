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
