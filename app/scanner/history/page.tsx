import type { Metadata } from "next";
import Command2Header from "@/components/command2/Command2Header";
import RvolScannerHistoryClient from "@/components/command2/RvolScannerHistoryClient";
import { getCommand2CurrentUser } from "@/lib/command2/currentUser";
import { requireMarketMemberPage } from "@/lib/marketMemberPage";

export const metadata: Metadata = {
  title: "RVOL Scanner History · Longboard",
  description: "Historical RVOL scanner signals by trading date.",
};

export const dynamic = "force-dynamic";

export default async function RvolScannerHistoryPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requireMarketMemberPage("/scanner/history", (await searchParams) ?? {});
  const currentUser = await getCommand2CurrentUser();

  return (
    <>
      <Command2Header activeTab="command" currentUser={currentUser} />
      <RvolScannerHistoryClient />
    </>
  );
}
