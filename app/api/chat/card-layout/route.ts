import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { loadCardOptions } from "@/lib/chatCardOptions.server";
import { SIX_SLOTS, isCardLayoutShape, validateCardLayout } from "@/lib/chatCards";
import { isSixWidthsShape, parseSixWidths } from "@/lib/chatSixWidths";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const VIEWS = { six: SIX_SLOTS } as const;
type View = keyof typeof VIEWS;
const parseView = (value: unknown): View | null => (value === "six" ? value : null);

/**
 * #379: a member's saved card layout for a multi-card view (Six). GET ?view=six returns it checked
 * against what the member can reach right now; POST {view, layout} checks and saves it. Cards the
 * member can't use (unknown types, rooms they're not in, DMs that aren't theirs, the Gainers Table
 * without the Gainers room) are saved and returned as empty slots; a malformed body is a 400.
 * The account always comes from the verified sign-in, never from the request.
 *
 * Card stacks: a spot may hold a stack of up to eight cards (lib/chatCardStacks.ts). It is saved in
 * the same `slots` column as { type, source, stack: [...], at }, where type and source are the card
 * being shown; a spot with one card is saved as { type, source }, as before. Every card in a stack
 * is checked like any other, and the ones the member can't use are dropped from it. The same card
 * may be in more than one spot.
 *
 * Two devices: every answer carries `version` (when the row was last saved; null: no row yet). A
 * POST may send it back as `base`, meaning "save only if the row is still the one I read". If the
 * member's other device has saved since, nothing is written and the answer is 409 with the row as
 * it is now ({ error: "layout_changed", layout, version, widths }), so the page can do its change
 * again on top of the newer cards instead of wiping them out. The check and the write are one
 * statement, so two saves at the same moment cannot both win. A POST without `base` (a page from
 * before this) saves as it always did.
 *
 * #470: the row also keeps Six's card widths (`widths`, or null for even). GET returns them as
 * `widths`; a POST that includes `widths` saves them (null resets to even), and one without leaves
 * them as they are. #474: widths are six shares, two rows of three, so each card has its own width;
 * a #470 value (three shares, one per column) is still accepted and read as the same for both rows. Until the column exists (the migration lands a little after the
 * code) GET leaves `widths` out and a POST saves the cards alone with `widthsSaved: false`, so the
 * page keeps the widths in the browser.
 */
async function handle(req: NextRequest, write: boolean) {
  if (write && !requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  let view: View | null, submitted: unknown, widths: number[] | null | undefined, base: string | null | undefined;
  if (write) {
    const payload = await req.json().catch(() => null);
    view = parseView(payload?.view);
    submitted = payload?.layout;
    if (!view || !isCardLayoutShape(submitted, VIEWS[view])) return json({ error: "invalid_layout" }, 400);
    if (payload && typeof payload === "object" && "widths" in payload) {
      if (!isSixWidthsShape(payload.widths)) return json({ error: "invalid_widths" }, 400);
      widths = parseSixWidths(payload.widths);
    }
    if (payload && typeof payload === "object" && "base" in payload) {
      if (payload.base !== null && (typeof payload.base !== "string" || !payload.base || payload.base.length > 64 || Number.isNaN(Date.parse(payload.base)))) return json({ error: "invalid_base" }, 400);
      base = payload.base;
    }
  } else view = parseView(req.nextUrl.searchParams.get("view"));
  if (!view) return json({ error: "invalid_view" }, 400);
  const loaded = await loadCardOptions(auth);
  if (!loaded.ok) return loaded.response;
  const options = loaded.options;
  const db = createChatAdminClient();
  if (!db) return json({ error: "layout_unavailable" }, 503);
  try {
    const read = (columns: string) =>
      db
        .from("chat_card_layouts")
        .select(columns)
        .eq("account_id", auth.user.id)
        .eq("view", view)
        .maybeSingle();
    /** The row as it is now, checked against what the member can reach; with widths where the column exists. */
    const current = async () => {
      const wide = await read("slots,widths,updated_at");
      const { data, error } = wide.error ? await read("slots,updated_at") : wide;
      if (error) return null;
      const saved = data as { slots: unknown; widths?: unknown; updated_at?: string } | null;
      return {
        layout: saved ? validateCardLayout(saved.slots, options, VIEWS[view]) : null,
        saved: !!saved,
        version: saved?.updated_at ?? null,
        ...(wide.error ? {} : { widths: saved ? parseSixWidths(saved.widths) : null }),
      };
    };
    if (write) {
      const layout = validateCardLayout(submitted, options, VIEWS[view]);
      const row = { account_id: auth.user.id, view, slots: layout, updated_at: new Date().toISOString() };
      /**
       * Saves the row. With `base`, only over the row that was read: a new row when there was none
       * (the table's key refuses a second), else an update of the row last saved at `base`.
       * "changed": the row is not the one that was read, and nothing was written.
       */
      const put = async (values: Record<string, unknown>): Promise<"saved" | "changed" | "failed"> => {
        if (base === undefined) return (await db.from("chat_card_layouts").upsert(values)).error ? "failed" : "saved";
        if (base === null) {
          const { error } = await db.from("chat_card_layouts").insert(values);
          return !error ? "saved" : error.code === "23505" ? "changed" : "failed";
        }
        const { data, error } = await db.from("chat_card_layouts").update(values).eq("account_id", auth.user.id).eq("view", view).eq("updated_at", base).select("updated_at");
        return error ? "failed" : data?.length ? "saved" : "changed";
      };
      let outcome = widths === undefined ? "failed" : await put({ ...row, widths });
      const widthsSaved = outcome === "saved";
      if (outcome === "failed") outcome = await put(row);
      if (outcome === "changed") {
        const now = await current();
        return now ? json({ error: "layout_changed", ...now }, 409) : json({ error: "layout_unavailable" }, 503);
      }
      if (outcome === "failed") return json({ error: "layout_unavailable" }, 503);
      return json({ layout, saved: true, version: row.updated_at, ...(widths === undefined ? {} : widthsSaved ? { widths, widthsSaved: true } : { widthsSaved: false }) });
    }
    const now = await current();
    return now ? json(now) : json({ error: "layout_unavailable" }, 503);
  } catch {
    return json({ error: "layout_unavailable" }, 503);
  }
}
export const GET = (req: NextRequest) => handle(req, false);
export const POST = (req: NextRequest) => handle(req, true);
