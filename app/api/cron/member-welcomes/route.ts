import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { resendQueuedWelcomes, retryPurchaseWelcomes, retryUpgradeEmails, retryWelcomes, supabaseWelcomeStore, sweepDuePurchaseWelcomes } from "@/lib/members/welcome";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * #390: the one automatic retry of a welcome email that failed to send (when no webhook came since),
 * then the welcome re-sends queued by hand (welcome_error 'resend_requested').
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  const store = supabaseWelcomeStore(db);
  // Purchases first: a buyer's own purchase welcome is never also retried by the per-person sweep.
  const purchases = await retryPurchaseWelcomes(store, 10);
  // Purchases whose welcome was never taken up (a webhook that stopped after recording them).
  const swept = await sweepDuePurchaseWelcomes(store, 10);
  const results = await retryWelcomes(store, 10);
  const resends = await resendQueuedWelcomes(store, 15);
  const upgrades = await retryUpgradeEmails(store, 10);
  return NextResponse.json(
    { retried: results.length, sent: results.filter((r) => r === "sent").length, purchasesRetried: purchases.length, purchasesSent: purchases.filter((r) => r === "sent").length, purchasesSwept: swept.length, purchasesSweptSent: swept.filter((r) => r === "sent").length, resendsClaimed: resends.length, resendsSent: resends.filter((r) => r === "sent").length, upgradesRetried: upgrades.length, upgradesSent: upgrades.filter((r) => r === "sent").length },
    { headers: { "Cache-Control": "no-store" } },
  );
}
