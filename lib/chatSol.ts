const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  minute: "numeric",
  second: "numeric",
});

export function parseSolSubject(subject: string) {
  const match =
    /^SOL Alert\. ([A-Z]{1,6}(?:\.[A-Z]{1,2})?) has an? (NEW|OPEN) signal\. ([A-Z][a-z]{2}) ([1-9]|[12]\d|3[01]), (\d{2}) ([1-9]|1[012]):([0-5]\d):([0-5]\d) (AM|PM) ET$/.exec(
      subject.trim(),
    );
  if (!match) return null;
  const [, ticker, kind, mon, day, yy, hour, minute, second, meridiem] = match;
  if (kind !== "NEW" && kind !== "OPEN") return null;
  const month = months.indexOf(mon);
  if (month < 0) return null;
  const year = 2000 + Number(yy);
  const h = (Number(hour) % 12) + (meridiem === "PM" ? 12 : 0);
  const wall = Date.UTC(year, month, Number(day), h, Number(minute), Number(second));
  // Round-trip both NYC offsets. Reject normalized dates and skipped hours.
  // In the repeated fall hour prefer the earlier occurrence.
  for (const offset of [4, 5]) {
    const instant = new Date(wall + offset * 3600000);
    const parts = Object.fromEntries(eastern.formatToParts(instant).map((p) => [p.type, Number(p.value)]));
    if (
      parts.year === year &&
      parts.month === month + 1 &&
      parts.day === Number(day) &&
      parts.hour === h &&
      parts.minute === Number(minute) &&
      parts.second === Number(second)
    )
      return { ticker, kind, signalAt: instant.toISOString() };
  }
  return null;
}
