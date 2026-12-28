import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { newsDay } from "@/lib/chatBigNews";
import Editor from "./Editor";

export const dynamic = "force-dynamic";
export default async function BigNewsPage() {
  const auth = await requireAdmin();
  if (!auth.ok) redirect(auth.status === 401 ? "/login" : "/");
  return <Editor defaultDay={newsDay(7)} />;
}
