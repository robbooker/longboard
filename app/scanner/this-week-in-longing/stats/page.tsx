import type { Metadata } from "next";
import LongingStatsClient from "./LongingStatsClient";
import { requireMarketMemberPage } from "@/lib/marketMemberPage";

export const metadata: Metadata = {
  title: "This Week in Longing — Stats | Longboard",
  description: "Timing, liquidity, and follow-through statistics for Longboard 5-minute RVOL signals.",
};

export default async function ThisWeekInLongingStatsPage() {
  await requireMarketMemberPage("/scanner/this-week-in-longing/stats");
  return <LongingStatsClient />;
}
