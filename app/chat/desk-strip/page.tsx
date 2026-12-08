import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import DeskStrip from "@/components/chat/deskStrip/DeskStrip";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { loadDeskStrip } from "@/lib/deskStripServer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Desk Strip"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * NEON-589 Desk Strip: owner-only one-row dashboard for a short, ultra-wide window.
 * Guarded identically to the Trading Desk: signed-out goes to login; anyone other than the
 * configured chat owner (other admins, members, bots, API/agent tokens) gets notFound().
 */
export default async function DeskStripPage() {
  const auth = await requireChatUser();
  if (!auth.ok) {
    if (auth.status === 401) redirect("/login?next=/chat/desk-strip");
    notFound();
  }
  if (!isChatOwner(auth)) notFound();

  const initial = await loadDeskStrip();
  return <DeskStrip initial={initial} />;
}
