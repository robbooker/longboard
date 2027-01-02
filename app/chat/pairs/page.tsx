import { notFound, redirect } from "next/navigation";
import { chatAccessNotice } from "@/lib/chatAccessNotice";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import Board from "./Board";
export const dynamic = "force-dynamic";
export const metadata = { title: "Pairs", robots: { index: false, follow: false } };
export default async function PairsPage() {
  const auth = await requireChatUser(undefined, undefined, { fresh: true });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/chat/login");
    const notice = chatAccessNotice(auth.status);
    return (
      <main>
        <h1>{notice.title}</h1>
        <p>{notice.body}</p>
      </main>
    );
  }
  if (auth.apiToken || auth.agent || !isChatAdmin(auth)) notFound();
  return <Board />;
}
