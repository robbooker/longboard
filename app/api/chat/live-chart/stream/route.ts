import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { SYMBOL, symbolOf } from "@/lib/liveChart/bars";
import { subscribe } from "@/lib/liveChart/feed.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ends before the platform's limit. The browser opens the next one a little earlier, which also checks the sign-in again. */
const OPEN_MS = 280_000;
/** Something to hear even when the stock is quiet, so the browser can tell a dead connection. */
const BEAT_MS = 10_000;

/** Streams one account may have open here: six charts on three devices, and room for the next ones to open before the last close. */
const MOST_OPEN = 30;
const open = new Map<string, number>();

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });

/** A stock's prices (?symbol=) as server-sent events. Anyone who may not open the live chart: 404. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return refuse("not_found", 404);
  const symbol = symbolOf(req.nextUrl.searchParams.get("symbol") ?? SYMBOL);
  if (!symbol) return refuse("bad_symbol", 400);
  const account = auth.user.id, others = open.get(account) ?? 0;
  if (others >= MOST_OPEN) return refuse("too_many", 429);
  open.set(account, others + 1);
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let going = true;
      const write = (text: string) => {
        if (!going) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      let leave = () => {};
      stop = () => {
        if (!going) return;
        going = false;
        const left = open.get(account)! - 1;
        if (left) open.set(account, left);
        else open.delete(account);
        leave();
        clearInterval(beat);
        clearTimeout(end);
        try {
          controller.close();
        } catch {
          // The browser had already gone.
        }
      };
      const beat = setInterval(() => write("event: beat\ndata: 1\n\n"), BEAT_MS);
      const end = setTimeout(stop, OPEN_MS);
      leave = subscribe(symbol, (message) => write(`data: ${JSON.stringify(message)}\n\n`));
      if (req.signal.aborted) stop();
      else req.signal.addEventListener("abort", stop);
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-cache, no-store, no-transform", "X-Accel-Buffering": "no" } });
}
