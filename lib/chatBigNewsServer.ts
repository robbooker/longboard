import type { createChatAdminClient } from "@/lib/chatAdmin";
import type { NewsRow } from "./chatBigNews";

type Db = NonNullable<ReturnType<typeof createChatAdminClient>>;
type Cache = { until: number; read: Promise<NewsRow | null> };
// Share the in-flight read across route bundles in this process, including an empty result.
const server = globalThis as typeof globalThis & { chatBigNews?: Cache };
export function forgetNews() {
  delete server.chatBigNews;
}
/** Straight from the database: an answer must never be dropped because this server still remembers the last item. */
export async function readShowing(db: Db) {
  const { data, error } = await db
    .from("chat_big_news")
    .select("id,title,line,button,href,media,audience,last_day,shown_at")
    .gte("shown_at", "1970-01-01")
    .order("shown_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return (data?.[0] as NewsRow | undefined) ?? null;
}
export function showingNews(db: Db) {
  if (!server.chatBigNews || server.chatBigNews.until <= Date.now()) {
    const read = readShowing(db).catch(() => {
      if (server.chatBigNews?.read === read) forgetNews();
      return null;
    });
    server.chatBigNews = { until: Date.now() + 60000, read };
  }
  return server.chatBigNews.read;
}
