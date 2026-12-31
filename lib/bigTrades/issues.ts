// The Big Trades newsletter's issues, read from the database (server only). The access check comes
// first: nothing is read for someone who may not see the newsletter.
import type { NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseInnerCircleApps } from "@/lib/clubAppsAccess";

export type BigTradesIssue = { slug: string; title: string; line: string; date: string; released: boolean };
type Refused = { status: "signed_out" | "no_access" | "missing" | "unavailable" };
type Row = { slug: string; title: string; line: string; issue_date: string; released_at: string | null };

export const ISSUE_STATUS = { signed_out: 401, no_access: 403, missing: 404, unavailable: 503 } as const;
const COLUMNS = "slug,title,line,issue_date,released_at";
const isReleased = (row: Row) => !!row.released_at && Date.parse(row.released_at) <= Date.now();

async function access(request: NextRequest): Promise<{ status: "ok"; admin: boolean } | Refused> {
  const auth = await requireChatUser(request);
  if (!auth.ok) return { status: auth.status === 503 ? "unavailable" : auth.status === 401 ? "signed_out" : "no_access" };
  // For people in a browser: never an API token or an agent (canUseInnerCircleApps refuses bots).
  if (auth.apiToken || auth.agent || !canUseInnerCircleApps(auth.access)) return { status: "no_access" };
  return { status: "ok", admin: auth.access.admin === true };
}

/** Every issue this person may see, newest first. Admins also see the ones not released yet. */
export async function listIssues(request: NextRequest): Promise<{ status: "ok"; issues: BigTradesIssue[] } | Refused> {
  const who = await access(request);
  if (who.status !== "ok") return who;
  const db = createChatAdminClient();
  if (!db) return { status: "unavailable" };
  const { data, error } = await db.from("big_trades_issues").select(COLUMNS).order("issue_date", { ascending: false }).order("slug");
  if (error) {
    console.error("[big-trades] list failed:", error.message);
    return { status: "unavailable" };
  }
  const issues = ((data ?? []) as Row[])
    .map((row) => ({ slug: row.slug, title: row.title, line: row.line, date: String(row.issue_date).slice(0, 10), released: isReleased(row) }))
    .filter((issue) => who.admin || issue.released);
  return { status: "ok", issues };
}

/** One issue's text and chart numbers. An issue not released yet is "missing" for a member. */
export async function loadIssue(
  slug: string,
  request: NextRequest,
): Promise<{ status: "ok"; markdown: string; charts: Record<string, unknown> } | Refused> {
  const who = await access(request);
  if (who.status !== "ok") return who;
  const db = createChatAdminClient();
  if (!db) return { status: "unavailable" };
  const { data, error } = await db.from("big_trades_issues").select(`${COLUMNS},markdown,charts`).eq("slug", slug).maybeSingle();
  if (error) {
    console.error("[big-trades] read failed:", error.message);
    return { status: "unavailable" };
  }
  const row = data as (Row & { markdown: string; charts: Record<string, unknown> }) | null;
  if (!row || !(who.admin || isReleased(row))) return { status: "missing" };
  // The report page always draws its number tiles; an issue may have none.
  return { status: "ok", markdown: row.markdown, charts: { tiles: [], ...row.charts } };
}
