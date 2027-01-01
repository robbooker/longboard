import { isUsMarketEarlyClose } from "@/lib/marketCalendar";
import { nyClockToUtcMs } from "@/lib/polygon/client";
export function closingTime(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return nyClockToUtcMs(y, m, d, isUsMarketEarlyClose(day) ? 13 : 16, 0);
}
