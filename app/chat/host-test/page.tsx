import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import HostTestClient from "@/components/chat/hostTest/HostTestClient";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { parseHostTestMode } from "@/lib/hostTest";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Host test"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Private owner-only Host Test page (Stage 1).
 * Guarded identically to /chat/desk-strip: signed-out goes to login; anyone other than the
 * configured chat owner (other admins, members, bots, API/agent tokens) gets notFound().
 */
export default async function HostTestPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawMode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const mode = parseHostTestMode(rawMode);

  const auth = await requireChatUser();
  if (!auth.ok) {
    if (auth.status === 401) {
      const next = mode === "watch" ? "/chat/host-test?mode=watch" : "/chat/host-test";
      redirect(`/login?next=${encodeURIComponent(next)}`);
    }
    notFound();
  }
  if (!isChatOwner(auth)) notFound();

  return <HostTestClient initialMode={mode} />;
}
