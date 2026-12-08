import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { loadChatUsageAdmin, requireUsageAdmin } from "@/lib/chatUsageAdmin";
import UsageAdmin from "./UsageAdmin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Chat Usage"),
  robots: { index: false, follow: false },
};

export default async function AdminUsagePage({
  searchParams,
}: {
  searchParams?: Promise<{ days?: string | string[] }>;
}) {
  const guard = await requireUsageAdmin();
  if (!guard.ok) redirect(guard.redirectTo);

  const params = searchParams ? await searchParams : {};
  const rawDays = Array.isArray(params.days) ? params.days[0] : params.days;
  const initialDays: 7 | 30 = rawDays === "30" ? 30 : 7;

  const loaded = await loadChatUsageAdmin();
  if (!loaded.ok) {
    return (
      <main style={{ padding: 32, fontFamily: "system-ui, sans-serif" }}>
        <h1>Chat usage</h1>
        <p>Usage counts are temporarily unavailable. Please refresh to try again.</p>
      </main>
    );
  }

  return <UsageAdmin data={loaded} initialDays={initialDays} />;
}
