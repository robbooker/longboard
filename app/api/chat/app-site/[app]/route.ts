import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { appSiteAddressFor } from "@/lib/chatAppSites.server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
/** One answer for "no such app", "not a site", "not yours" and "not signed in": nothing to tell apart. */
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers });

/**
 * An app that is a site of its own (lib/chatApps.ts `site`): sends a member who has the app on to
 * the site. Its Apps row, its pin and its frame all point here, so the site's address is never in
 * what the browser downloads and is only ever sent to a member who may use the app.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ app: string }> }) {
  const { app } = await params;
  const auth = await requireChatUser(req);
  if (!auth.ok) return notFound();
  let address: string | null = null;
  try {
    address = await appSiteAddressFor(auth, app);
  } catch {
    return notFound();
  }
  if (!address) return notFound();
  return new NextResponse(null, { status: 302, headers: { ...headers, Location: address } });
}
