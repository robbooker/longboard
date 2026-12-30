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

/** A stock's prices (?symbol=) as server-sent events. Anyone who may not open the live chart: 404. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  const symbol = symbolOf(req.nextUrl.searchParams.get("symbol") ?? SYMBOL);
  if (!symbol) return NextResponse.json({ error: "bad_symbol" }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const write = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      let leave = () => {};
      stop = () => {
        if (!open) return;
        open = false;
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
