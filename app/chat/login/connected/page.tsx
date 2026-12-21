import Link from "next/link";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireChatUser } from "@/lib/chatAuth";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { parseChatRoom } from "@/lib/publicChat";
import { chatLoginPageQuery } from "@/lib/chatLoginPage";
import ShortScoutProfileSwitch from "@/components/chat/ShortScoutProfileSwitch";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { shortScoutProfileState } from "@/lib/chatShortScoutProfile";
export const dynamic = "force-dynamic";
export const metadata = { title: bookerTitle("ShortScout"), referrer: "no-referrer" };
export default async function Connected({
  searchParams,
}: {
  searchParams: Promise<{ room?: string; popout?: string; stage?: string; page?: string | string[] }>;
}) {
  const auth = await requireChatUser();
  if (!auth.ok) redirect("/chat/login");
  const params = await searchParams;
  const requested = parseChatRoom(params.room) ?? "social";
  const hasAccess = canAccessChatRoom(auth.access, requested);
  const room = hasAccess ? requested : "social";
  const stage = hasAccess && params.stage === "1";
  // #444: once the ShortScout profile was merged into this one there is one profile, no switch.
  const merged = (await shortScoutProfileState(createChatAdminClient(), auth)) === "merged";
  return (
    <main style={{ maxWidth: 680, margin: "40px auto", padding: 24, lineHeight: 1.6 }}>
      <h1>
        {auth.hasSeparateShortScoutProfile ? "ShortScout membership connected" : "ShortScout profile options"}
      </h1>
      <p>
        {merged
          ? "Your ShortScout membership works in this chat profile. Your ShortScout and Rob Booker Chat profiles are now one: your earlier ShortScout messages show under this profile, and signing in with ShortScout opens it too."
          : auth.hasSeparateShortScoutProfile
            ? "You can use your verified ShortScout membership from this Rob Booker Chat profile. Existing profiles and inboxes remain separate."
            : "You can verify your ShortScout membership again from chat. Existing profiles and inboxes remain separate."}
      </p>
      <p>
        <Link href={`/chat?room=${room}${params.popout === "1" ? "&popout=1" : ""}${stage ? "&stage=1" : ""}${chatLoginPageQuery(params.page)}`}>Continue to chat →</Link>
      </p>
      <ShortScoutProfileSwitch
        accountId={auth.user.id}
        canDisconnect={!!auth.hasSeparateShortScoutProfile && !auth.serverSession}
        merged={merged}
      />
    </main>
  );
}
