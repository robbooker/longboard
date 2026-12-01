import { createChatAdminClient } from "@/lib/chatAdmin";
import {
  parseShortSellingReports,
  type RawReportMessage,
  type ShortSellingReport,
} from "./parse";
import { withFirstReportHeadline } from "./firstReports";

const MAX_REPORT_MESSAGES = 400;

export async function loadShortSellingReports(): Promise<ShortSellingReport[]> {
  const admin = createChatAdminClient();
  if (!admin) return [];

  const { data, error } = await admin
    .from("longboard_chat_messages")
    .select("id, author_label, body, created_at")
    .eq("room_slug", "short-selling-news")
    .eq("author_label", "Short Selling News")
    .eq("removed", false)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(MAX_REPORT_MESSAGES);

  if (error || !Array.isArray(data)) return [];
  return parseShortSellingReports(data as RawReportMessage[]).map(withFirstReportHeadline);
}
