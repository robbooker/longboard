export type Alert = { id: string; symbol: string; price: number };
export type Fired = Alert & { firedPrice: number; firedAt: string };
export type Alerts = { me: string; waiting: Alert[]; fired: Fired[] };
export type Side = "up" | "down" | null;
export type Armed = Alert & { account_id: string; armed_at: string; side: Side };
export type Tick = { fmv?: number; fmv_last_updated?: number; last_minute?: { last_updated?: number; high?: number; low?: number; close?: number; open?: number } };

export const LIMIT = 50;
export const validPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
export const sideOf = (price: number, now: unknown): Side => !validPrice(now) || price === now ? null : price > now ? "up" : "down";

// Finished minutes are stamped just after their end. A partial minute could include an earlier crossing.
export function checkPrice({ price, armed_at, side }: Pick<Armed, "price" | "armed_at" | "side">, tick: Tick, now: number) {
  const armed = Date.parse(armed_at), at = Math.round(Number(tick.fmv_last_updated) / 1e6);
  const current = validPrice(tick.fmv) && at > armed && at <= now && now - at <= 30000 ? tick.fmv : null;
  const bar = tick.last_minute, end = Math.floor(Math.round(Number(bar?.last_updated) / 1e6) / 60000) * 60000;
  const minute = end - 60000 > armed && end <= now ? bar : null;
  const direction = side ?? sideOf(price, minute?.open);
  const hit = (value: unknown) => validPrice(value) && (direction === "up" ? value >= price : direction === "down" && value <= price);
  const wick = direction === "up" ? minute?.high : minute?.low;
  const fired = hit(current) || hit(wick);
  return {
    side: direction ?? sideOf(price, minute?.close) ?? sideOf(price, current),
    firedPrice: fired ? current ?? (validPrice(minute?.close) ? minute.close : wick) : null,
  };
}
