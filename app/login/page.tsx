import { accountCodeSignInEnabled } from "@/lib/accountCodeSignIn";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { bookerTitle } from "@/lib/bookerTitle";
import { parseChatRoom } from "@/lib/publicChat";
import { chatLoginStageFlag } from "@/lib/chatLoginStage";
import { chatLoginPageParam } from "@/lib/chatLoginPage";
import { requestHostFromHeaders, signInBrand } from "@/lib/chatBrand";
import LoginForm from "@/components/login/LoginForm";
import { chatLoginFonts } from "@/components/login/chatLoginFonts";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<Metadata> {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return { title: brand === "robbooker" ? bookerTitle("Sign in") : "Sign in — Longboard" };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  let chatEntry = false;
  let chatBackHref = "/chat/login";
  if (typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\")) {
    try {
      const target = new URL(next, "https://longboardai.com");
      chatEntry = target.pathname === "/chat";
      if (chatEntry) {
        const room = target.searchParams.get("room");
        const params = new URLSearchParams();
        if (room && parseChatRoom(room)) params.set("room", room);
        if (target.searchParams.get("popout") === "1") params.set("popout", "1");
        if (chatLoginStageFlag(target.searchParams)) params.set("stage", "1");
        const page = chatLoginPageParam(target.searchParams);
        if (page) params.set("page", page);
        chatBackHref += params.size ? `?${params}` : "";
      }
    } catch { /* Keep the standard login for invalid destinations. */ }
  }
  const useChatStyle = chatEntry || brand === "robbooker";
  return (
    <LoginForm
      allowCode={useChatStyle && accountCodeSignInEnabled()}
      chatEntry={chatEntry}
      brand={brand}
      fontClass={useChatStyle ? chatLoginFonts : ""}
      chatBackHref={chatBackHref}
    />
  );
}
