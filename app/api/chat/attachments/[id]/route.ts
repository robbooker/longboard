import { ensureAttachmentPreview } from "@/lib/chatAttachmentPreview";
import { audioAccess } from "@/lib/chatAudioAccess";
import { voiceDuration } from "@/lib/chatVoice";
import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { CHAT_UUID } from "@/lib/chatMembers";
import {
  attachmentAccess,
  AttachmentError,
  canUploadCsvAttachment,
  CHAT_ATTACHMENT_BUCKET,
} from "@/lib/chatAttachments";
import {
  attachmentSignature,
  CHAT_FILE_MAX_BYTES,
  CSV_ADMIN_ONLY_ERROR,
  isCsvAttachment,
  isHtmlAttachment,
  type ChatFileType,
} from "@/lib/chatAttachmentValidation";
import { inertDownloadHeaders } from "@/lib/chatAttachmentDownload";
import { scanAttachment, MalwareScanError } from "@/lib/chatMalwareScan";
import { rebuildChatImage, imageDimensions } from "@/lib/chatImageRebuild";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
// Image views may be reused by this browser for a while instead of re-running
// this route on every room open. The redirect expires before its signed link.
// Trade-off: a viewer who already loaded an image can still see it for up to
// that long after the message is deleted. Downloads and voice notes stay
// single-use (60 s, no-store), and so does everything in private DMs.
const THUMBNAIL_SIGN_S = 3600,
  PREVIEW_SIGN_S = 600;
const viewHeaders = (signedFor: number) => ({
  ...headers,
  "Cache-Control": `private, max-age=${signedFor - 60}`,
});
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
type Context = { params: Promise<{ id: string }> };
async function context(req: NextRequest, ctx: Context, write = false) {
  if (write && !requestOriginAllowed(req)) throw new AttachmentError("Origin not allowed.", 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) throw new AttachmentError(auth.error, auth.status);
  const { id } = await ctx.params;
  if (!CHAT_UUID.test(id)) throw new AttachmentError("File unavailable.", 404);
  const db = createChatAdminClient();
  if (!db) throw new AttachmentError("Files unavailable.", 503);
  const { data: file, error } = await db.from("chat_attachments").select("*").eq("id", id).maybeSingle();
  if (error) throw new AttachmentError("Files unavailable.", 503);
  if (!file) throw new AttachmentError("File unavailable.", 404);
  const member = await attachmentAccess(db, auth, file, write);
  if (write && member.id !== file.member_id) throw new AttachmentError("File unavailable.", 404);
  if (write && isCsvAttachment(file.mime_type) && !canUploadCsvAttachment(auth))
    throw new AttachmentError(CSV_ADMIN_ONLY_ERROR, 403);
  return { db, file };
}
function failure(e: unknown) {
  return json(
    {
      error:
        e instanceof AttachmentError || e instanceof MalwareScanError
          ? e.message
          : "File operation unavailable. Please try again.",
    },
    e instanceof AttachmentError ? e.status : 503,
  );
}
export async function POST(req: NextRequest, ctx: Context) {
  try {
    const { db, file } = await context(req, ctx, true);
    if (file.status === "ready") return json({ ready: true });
    if (file.status !== "pending")
      throw new AttachmentError(
        file.status === "scanning" ? "This file is still being scanned." : "Select this file again to retry.",
        409,
      );
    if (Date.now() - Date.parse(file.created_at) > 2 * 60 * 60 * 1000)
      throw new AttachmentError("This upload expired. Select it again.", 410);
    const token = randomUUID(),
      path = `clean/${randomUUID()}`;
    const claimed = await db
      .from("chat_attachments")
      .update({
        status: "scanning",
        scan_token: token,
        scan_started_at: new Date().toISOString(),
        object_path: path,
      })
      .eq("id", file.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (claimed.error) throw new AttachmentError("File scanning unavailable.", 503);
    if (!claimed.data) throw new AttachmentError("This file is already being processed.", 409);
    try {
      const stored = await db.storage.from(CHAT_ATTACHMENT_BUCKET).download(file.upload_path);
      if (stored.error || !stored.data)
        throw new AttachmentError("Upload incomplete. Select the file again.");
      if (stored.data.size !== file.byte_size)
        throw new AttachmentError("Uploaded size does not match the selected file.");
      const bytes = new Uint8Array(await stored.data.arrayBuffer());
      if (!attachmentSignature(bytes, file.mime_type as ChatFileType))
        throw new AttachmentError("The file contents do not match its type.");
      const duration = file.mime_type === "audio/wav" ? voiceDuration(bytes) : null;
      const started = Date.now();
      // PNG and JPEG are rebuilt from their pixels (about a second); everything else, and any
      // image that won't rebuild cleanly, takes the external scan (about 6–7 s).
      const rebuilt = await rebuildChatImage(bytes, file.mime_type);
      if (!rebuilt) await scanAttachment(bytes, file.mime_type);
      const safe = rebuilt ?? bytes;
      // Store the exact rebuilt or scanned buffer at a new server-only key. Never promote the
      // mutable quarantine path or trust an object that changed during the scan.
      const clean = await db.storage
        .from(CHAT_ATTACHMENT_BUCKET)
        .upload(path, safe, { contentType: file.mime_type, upsert: false, cacheControl: "0" });
      if (clean.error) throw new AttachmentError("Could not save the scanned file. Select it again.", 503);
      if (file.mime_type.startsWith("image/")) {
        // Preview failure must not reject an otherwise clean original.
        await ensureAttachmentPreview(db, { ...file, status: "scanning", object_path: path }, safe).catch(
          () => undefined,
        );
      }
      const dims = file.mime_type.startsWith("image/") ? await imageDimensions(safe) : null;
      const readyUpdate = (withDims: boolean) =>
        db
          .from("chat_attachments")
          .update({
            status: "ready",
            ...(duration !== null ? { duration_seconds: duration } : {}),
            ...(withDims && dims ? { width: dims[0], height: dims[1] } : {}),
            byte_size: safe.length,
            sha256: createHash("sha256").update(safe).digest("hex"),
            scan_token: null,
          })
          .eq("id", file.id)
          .eq("status", "scanning")
          .eq("scan_token", token)
          .select("id")
          .maybeSingle();
      let saved = await readyUpdate(true);
      // MEDIA-SIZE: before 20261016120000_chat_attachment_dimensions.sql is applied the
      // width/height columns do not exist; save without them (the preview size still applies).
      if (saved.error && dims) saved = await readyUpdate(false);
      if (saved.error || !saved.data)
        throw new AttachmentError("Upload was cancelled. Select the file again.", 409);
      console.info("[chat-attachment] ready", {
        via: rebuilt ? "rebuild" : "scan",
        type: file.mime_type,
        ms: Date.now() - started,
      });
      return json({ ready: true });
    } catch (e) {
      await db
        .from("chat_attachments")
        .update({ status: "rejected", scan_token: null })
        .eq("id", file.id)
        .eq("status", "scanning")
        .eq("scan_token", token);
      throw e;
    }
  } catch (e) {
    return failure(e);
  }
}
export async function GET(req: NextRequest, ctx: Context) {
  try {
    const { db, file } = await context(req, ctx);
    if (file.status !== "attached" || (!file.room_message_id && !file.dm_message_id) || !file.object_path)
      throw new AttachmentError("File unavailable.", 404);
    const checkLinked = async () => {
      const linked = await (
        file.conversation_id
          ? db
              .from("longboard_chat_direct_messages")
              .select("id")
              .eq("id", file.dm_message_id)
              .eq("conversation_id", file.conversation_id)
              .is("deleted_at", null)
          : db
              .from("longboard_chat_messages")
              .select("id")
              .eq("id", file.room_message_id)
              .eq("room_slug", file.room_slug)
      )
        .contains("attachment_ids", [file.id])
        .maybeSingle();
      if (linked.error) throw new AttachmentError("Files unavailable.", 503);
      if (!linked.data) throw new AttachmentError("File unavailable.", 404);
    };
    await checkLinked();
    if (isHtmlAttachment(file.mime_type) || isCsvAttachment(file.mime_type)) {
      // HTML and CSV (#544) are never rendered inline and never handed out as signed storage links:
      // recipients only get a forced download of the scanned bytes from this route.
      if (req.nextUrl.searchParams.has("thumbnail") || req.nextUrl.searchParams.has("play"))
        throw new AttachmentError("Preview unavailable.", 404);
      if (!file.sha256 || file.byte_size > CHAT_FILE_MAX_BYTES)
        throw new AttachmentError("File unavailable.", 404);
      const stored = await db.storage
        .from(CHAT_ATTACHMENT_BUCKET)
        .download(file.object_path, {}, { signal: AbortSignal.timeout(15_000) });
      if (stored.error || !stored.data) throw new AttachmentError("File unavailable.", 503);
      const bytes = new Uint8Array(await stored.data.arrayBuffer());
      if (bytes.length !== file.byte_size || createHash("sha256").update(bytes).digest("hex") !== file.sha256)
        throw new AttachmentError("File unavailable.", 503);
      return new NextResponse(bytes, {
        status: 200,
        headers: inertDownloadHeaders(
          file.filename,
          bytes.length,
          isCsvAttachment(file.mime_type) ? "text/csv" : "application/octet-stream",
        ),
      });
    }
    if (req.nextUrl.searchParams.get("thumbnail") === "1") {
      const path = await ensureAttachmentPreview(db, file);
      // Recheck deletion, binding and authorization after potentially slow decoding.
      const fresh = await context(req, ctx);
      if (
        fresh.file.status !== "attached" ||
        fresh.file.preview_path !== path ||
        fresh.file.object_path !== file.object_path
      )
        throw new AttachmentError("File unavailable.", 404);
      await checkLinked();
      const signedFor = file.conversation_id ? 60 : THUMBNAIL_SIGN_S;
      const signed = await db.storage.from(CHAT_ATTACHMENT_BUCKET).createSignedUrl(path, signedFor);
      if (signed.error || !signed.data) throw new AttachmentError("Preview unavailable.", 503);
      return new NextResponse(null, {
        status: 302,
        headers: {
          ...(file.conversation_id ? headers : viewHeaders(signedFor)),
          Location: signed.data.signedUrl,
        },
      });
    }
    if (file.mime_type === "audio/wav") await audioAccess(req, file.id);
    const image = req.nextUrl.searchParams.get("preview") === "1" && file.mime_type.startsWith("image/");
    const preview = image || (req.nextUrl.searchParams.get("play") === "1" && file.mime_type === "audio/wav");
    const imageView = image && !file.conversation_id,
      signedFor = imageView ? PREVIEW_SIGN_S : 60;
    const signed = await db.storage
      .from(CHAT_ATTACHMENT_BUCKET)
      .createSignedUrl(file.object_path, signedFor, preview ? {} : { download: file.filename });
    if (signed.error) throw new AttachmentError("File unavailable.", 503);
    return new NextResponse(null, {
      status: 302,
      headers: { ...(imageView ? viewHeaders(signedFor) : headers), Location: signed.data.signedUrl },
    });
  } catch (e) {
    return failure(e);
  }
}
export async function DELETE(req: NextRequest, ctx: Context) {
  try {
    const { db, file } = await context(req, ctx);
    if (!requestOriginAllowed(req)) throw new AttachmentError("Origin not allowed.", 403);
    // Cancellation requires ownership but remains possible while a room is paused.
    const auth = await requireChatUser(req);
    if (!auth.ok) throw new AttachmentError(auth.error, auth.status);
    const member = await attachmentAccess(db, auth, file);
    if (member.id !== file.member_id) throw new AttachmentError("File unavailable.", 404);
    const removed = await db.from("chat_attachments").delete().eq("id", file.id).neq("status", "attached");
    if (removed.error) throw new AttachmentError("Could not remove file.", 503);
    return json({ ok: true });
  } catch (e) {
    return failure(e);
  }
}
