import { requireChatUser } from "@/lib/chatAuth";
import { canWatchTv, tvAudience } from "@/lib/tv/server";

/**
 * Whether this page request may watch: always in public mode (no sign-in is read, so the page stays
 * static); in members mode only a signed-in real member.
 */
export async function tvPageAccess(): Promise<"ok" | "sign_in" | "not_member"> {
  if (tvAudience() !== "members") return "ok";
  const auth = await requireChatUser();
  if (canWatchTv(auth)) return "ok";
  return auth.ok ? "not_member" : "sign_in";
}
