import { rawChatTokens, type ChatMessagePart } from "./chatLinkTokens";
import { chatStylePairs, styleMarks } from "./chatTextStyle";
export type { ChatMessagePart } from "./chatLinkTokens";

export type TradingViewSnapshot = {
  chartId: string;
  href: string;
  imageUrl: string;
};

const TRADING_VIEW_HOSTS = new Set(["tradingview.com", "www.tradingview.com"]);

// Split at paired marks before looking for links, just as the message renderer does.
// Callers rewriting the original message need the markers back as separate text.
export function tokenizeChatMessage(body: string, keepMarks = false): ChatMessagePart[] {
  const pairs = chatStylePairs(body);
  if (!pairs.length) return rawChatTokens(body);
  const edges = new Map<number, string>();
  for (const { start, end, style } of pairs) {
    edges.set(start, styleMarks[style]);
    edges.set(end, styleMarks[style]);
  }
  const parts: ChatMessagePart[] = [];
  let cursor = 0;
  for (let i = 0; i < body.length; i++) {
    const mark = edges.get(i);
    if (!mark) continue;
    if (cursor < i) parts.push(...rawChatTokens(body.slice(cursor, i)));
    if (keepMarks) parts.push({ kind: "text", value: mark });
    cursor = i + mark.length;
  }
  if (cursor < body.length) parts.push(...rawChatTokens(body.slice(cursor)));
  return parts;
}

export function tradingViewSnapshotFromText(body: string): TradingViewSnapshot | null {
  for (const part of tokenizeChatMessage(body)) {
    if (part.kind !== "link") continue;

    let url: URL;
    try {
      url = new URL(part.href);
    } catch {
      continue;
    }

    if (url.protocol !== "https:" || !TRADING_VIEW_HOSTS.has(url.hostname.toLowerCase())) continue;

    const match = url.pathname.match(/^\/x\/([A-Za-z0-9]{8})\/?$/);
    if (!match || url.search || url.hash) continue;

    const chartId = match[1];
    return {
      chartId,
      href: `https://www.tradingview.com/x/${chartId}/`,
      imageUrl: `https://s3.tradingview.com/snapshots/${chartId[0].toLowerCase()}/${chartId}.png`,
    };
  }

  return null;
}
