import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import ChatProductAccess from "@/components/chat/ChatProductAccess";
import { bookerTitle } from "@/lib/bookerTitle";
import { allowedChatRooms } from "@/lib/chatAccess";
import { canLinkShortScout, requireChatUser } from "@/lib/chatAuth";
import { resolveProductAccessRoute } from "@/lib/chatProductAccess";
import { chatLookFromCookies } from "@/lib/chatTheme";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: bookerTitle("Get access"),
  referrer: "no-referrer",
  robots: { index: false },
};

/**
 * #546 round 3: contact page for locked sold products in the chat sidebar (`/chat/access?product=<fold>`).
 * Signed-out visitors redirect to `/chat/login`; viewers who already have the product redirect
 * straight to its main room; unknown or missing `product` shows a general version.
 */
export default async function ChatAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ product?: string | string[]; popout?: string | string[] }>;
}) {
  const params = await searchParams;
  const productParam = typeof params.product === "string" ? params.product : undefined;
  const popout = params.popout === "1";
  const auth = await requireChatUser();
  const resolution = resolveProductAccessRoute({
    authenticated: auth.ok,
    allowedRooms: auth.ok ? allowedChatRooms(auth.access) : [],
    productParam,
  });

  if (resolution.action === "redirect") redirect(resolution.to);

  const initialTheme = chatLookFromCookies(await cookies());
  const connectShortScoutHref =
    auth.ok && resolution.product === "ss" && canLinkShortScout(auth)
      ? `/api/chat/login/start?link=1&room=shortscout${popout ? "&popout=1" : ""}`
      : null;
  return (
    <ChatProductAccess
      initialTheme={initialTheme}
      accountId={auth.ok ? auth.user.id : ""}
      heading={resolution.heading}
      productName={resolution.productName}
      contact={resolution.contact}
      connectShortScoutHref={connectShortScoutHref}
    />
  );
}
