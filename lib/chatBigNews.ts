import { z } from "zod";
import { canBringAi, canOpenYourAiPage } from "@/lib/bringAi/access";

export function newsDay(offset = 0, now = new Date()) {
  const today = now.toLocaleDateString("sv-SE", { timeZone: "America/New_York" });
  const day = new Date(today + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\r\n]/.test(v) && !v.includes("\0"));
/** A page of the chat, or of Rob Booker TV (/tv, the same pages tv.robbooker.com serves). */
const local = z
  .string()
  .trim()
  .regex(/^\/(?:chat|tv)(?:[/?#]|$)/)
  .refine((v) => {
    if (!/^\/(?:chat|tv)/.test(v) || /[\\\s]/.test(v)) return false;
    return /^\/(?:chat|tv)(?:\/|$)/.test(new URL(v, "https://local.invalid").pathname);
  });
export const mediaPath = z.string().regex(/^\/chat\/(?:[\w-]+\/)*[\w.-]+\.(?:webp|png|jpg|mp4)$/);
const fields = z
  .object({
    title: text(60),
    line: text(140),
    button: text(24),
    href: local,
    media: mediaPath.nullish().transform((v) => v ?? null),
    audience: z.enum(["everyone", "bot", "admins"]),
    last_day: z.string().date(),
  })
  .strict();
const id = z.string().uuid();
export const newsWrite = z.discriminatedUnion("action", [
  z.object({ action: z.literal("stop"), id }).strict(),
  z.object({ action: z.enum(["save", "show"]), id: id.nullable(), fields }).strict(),
]);
export const newsAction = z.object({ id, action: z.enum(["open", "close"]) }).strict();
export type NewsFields = z.infer<typeof fields>;
export type NewsRow = NewsFields & { id: string; shown_at: string | null };
export type NewsItem = Pick<NewsRow, "id" | "title" | "line" | "button" | "href" | "media">;
export type NewsTotals = NewsRow & { opened: number; closed: number };

type Viewer = Parameters<typeof canOpenYourAiPage>[0];
export function humanViewer(auth: Viewer) {
  return !auth.apiToken && !auth.agent && !auth.access.botRooms;
}

// The unique partial index allows only one showing row. Never include targeting or counts.
export function chooseNews(
  row: NewsRow | null,
  auth: Viewer,
  seen: boolean,
  today = newsDay(),
): NewsItem | null {
  if (!row?.shown_at || seen || row.last_day < today || !humanViewer(auth)) return null;
  if (!(
    row.audience === "everyone" ||
    (row.audience === "admins" && auth.access.admin) ||
    (row.audience === "bot" && canOpenYourAiPage(auth) && (auth.access.admin || canBringAi(auth.access)))
  ))
    return null;
  const { id, title, line, button, href, media } = row;
  return { id, title, line, button, href, media };
}
