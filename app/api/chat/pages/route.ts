import { randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import {
  MAX_PENDING_PAGE_SUGGESTIONS,
  pageSlug,
  parsePageInput,
} from "@/lib/chatPages";
import {
  pagesJson,
  projectPage as project,
  projectSuggestion,
  readBody,
  readChatPagesList,
  requirePagesMember,
  SUGGESTION_COLUMNS,
  UNAVAILABLE,
  validId,
  type PageRow,
  type SuggestionRow,
} from "@/lib/chatPagesServer";
export const dynamic = "force-dynamic";

// LB-PAGES (#321): the sidebar's pages. Any chat member reads them; admins add and remove them.
// #329: a member's new page is a suggestion, seen only by them and by admins until an admin
// approves it (PATCH). A declined one stays, marked, until the member dismisses it (DELETE ?dismiss=1).

/** This site's own host names: an embedded page may not frame the chat itself. */
function ownHosts(req: NextRequest) {
  const hosts = [req.headers.get("host"), req.headers.get("x-forwarded-host"), req.nextUrl.host];
  try {
    if (process.env.NEXT_PUBLIC_SITE_URL) hosts.push(new URL(process.env.NEXT_PUBLIC_SITE_URL).host);
  } catch {}
  return hosts.filter((host): host is string => !!host);
}

export async function GET(req: NextRequest) {
  const gate = await requirePagesMember(req, false);
  if (!gate.ok) return gate.response;
  try {
    const list = await readChatPagesList(gate.viewer);
    return list ? pagesJson(list) : pagesJson({ error: UNAVAILABLE }, 503);
  } catch {
    return pagesJson({ error: UNAVAILABLE }, 503);
  }
}

export async function POST(req: NextRequest) {
  const gate = await requirePagesMember(req, true);
  if (!gate.ok) return gate.response;
  const { admin, isAdmin, memberId } = gate.viewer;
  const parsed = parsePageInput(await readBody(req), ownHosts(req));
  if (!parsed.ok) return pagesJson({ error: parsed.error }, 400);
  try {
    // #329: an admin's page is live at once; a member's waits for an admin. Decided here from the
    // verified viewer, never from anything the caller sent.
    const fields = {
      slug: pageSlug(parsed.value.name, randomBytes(3).toString("hex")),
      name: parsed.value.name,
      kind: parsed.value.kind,
      embed_url: parsed.value.embedUrl,
      created_by: memberId,
    };
    if (!isAdmin) {
      const { data, error } = await admin
        .from("chat_pages")
        .insert({ ...fields, status: "pending", suggested_by: memberId })
        .select(SUGGESTION_COLUMNS)
        .single();
      if (error?.message?.includes("chat_page_suggestion_limit"))
        return pagesJson({ error: `You already have ${MAX_PENDING_PAGE_SUGGESTIONS} pages waiting for approval. Please wait for an admin to look at them.` }, 409);
      if (error || !data) return pagesJson({ error: UNAVAILABLE }, 503);
      return pagesJson({ suggestion: projectSuggestion(data as SuggestionRow) }, 201);
    }
    const { data, error } = await admin.from("chat_pages").insert(fields).select("id, slug, name, kind, embed_url, built_in").single();
    if (error || !data) return pagesJson({ error: UNAVAILABLE }, 503);
    return pagesJson({ page: project(data as PageRow) }, 201);
  } catch {
    return pagesJson({ error: UNAVAILABLE }, 503);
  }
}

/** #329: an admin approves or declines a suggestion that is still waiting. */
export async function PATCH(req: NextRequest) {
  const gate = await requirePagesMember(req, true);
  if (!gate.ok) return gate.response;
  const { admin, isAdmin, memberId } = gate.viewer;
  if (!isAdmin) return pagesJson({ error: "Only admins can approve or decline pages." }, 403);
  const body = await readBody(req);
  const decision = body?.decision === "approve" ? "approved" : body?.decision === "decline" ? "declined" : null;
  if (!decision) return pagesJson({ error: "Choose approve or decline." }, 400);
  if (!validId(body?.id)) return pagesJson({ error: "That page can't be found." }, 400);
  try {
    // Only a page still pending changes, so a page can't be decided twice or an approved page pulled.
    const { data, error } = await admin
      .from("chat_pages")
      .update({ status: decision, decided_by: memberId, decided_at: new Date().toISOString() })
      .eq("id", body!.id)
      .eq("status", "pending")
      .select("id");
    if (error) return pagesJson({ error: UNAVAILABLE }, 503);
    if (!data?.length) return pagesJson({ error: "That suggestion has already been decided." }, 409);
    return pagesJson({ ok: true, status: decision });
  } catch {
    return pagesJson({ error: UNAVAILABLE }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const gate = await requirePagesMember(req, true);
  if (!gate.ok) return gate.response;
  const { admin, isAdmin, memberId } = gate.viewer;
  const id = req.nextUrl.searchParams.get("id");
  // #329: a member clears their own declined suggestion from their sidebar, and nothing else.
  if (req.nextUrl.searchParams.get("dismiss") === "1") {
    if (!validId(id)) return pagesJson({ error: "That page can't be found." }, 400);
    try {
      const { data, error } = await admin
        .from("chat_pages")
        .delete()
        .eq("id", id)
        .eq("suggested_by", memberId)
        .eq("status", "declined")
        .select("id");
      if (error) return pagesJson({ error: UNAVAILABLE }, 503);
      if (!data?.length) return pagesJson({ error: "That page can't be found." }, 404);
      return pagesJson({ ok: true });
    } catch {
      return pagesJson({ error: UNAVAILABLE }, 503);
    }
  }
  if (!isAdmin) return pagesJson({ error: "Only admins can remove pages." }, 403);
  if (!validId(id)) return pagesJson({ error: "That page can't be found." }, 400);
  try {
    // The three starting pages stay; added pages (and their links) can be removed.
    const { data, error } = await admin
      .from("chat_pages")
      .delete()
      .eq("id", id)
      .eq("built_in", false)
      .select("id");
    if (error) return pagesJson({ error: UNAVAILABLE }, 503);
    if (!data?.length) return pagesJson({ error: "That page can't be removed." }, 404);
    return pagesJson({ ok: true });
  } catch {
    return pagesJson({ error: UNAVAILABLE }, 503);
  }
}
