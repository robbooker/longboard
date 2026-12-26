import type { Insights } from "./insights";
import type { DesignVoteResults, GroupResult } from "./results";

// The admin's CSV export: the same totals as the results page, as one file of plain tables.
// Counts and rates only. No email address, voter id, account id or written answer is in it.

type Cell = string | number | null;

/** One CSV cell: quoted when it needs it, and never able to start a spreadsheet formula. */
export function csvCell(value: Cell): string {
  if (value === null) return "";
  const text = typeof value === "number" ? String(value) : /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const rate = (value: number | null) => (value === null ? null : Math.round(value * 1000) / 1000);

export function designVoteCsv(results: DesignVoteResults, insights: Insights): string {
  const lines: string[] = [];
  const table = (title: string, header: string[], rows: Cell[][]) => {
    lines.push(csvCell(title), header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(",")), "");
  };
  const groups: Array<[string, GroupResult]> = [["Everyone", results.all], ["Signed-in members", results.members], ["Everyone else", results.others]];
  table("Voters", ["Group", "Voters", "Finished every screen", "Picks", "Skips"], groups.map(([name, group]) => [name, group.voters, group.finishedAll, group.picks, group.skips]));
  table("Styles, all screens", ["Group", "Style", "Wins", "Times shown", "Win rate"], groups.flatMap(([name, group]) => group.overall.map((row) => [name, row.style, row.wins, row.shown, rate(row.rate)])));
  table("Styles by screen", ["Group", "Screen", "Style", "Wins", "Times shown", "Win rate", "Knockout wins"], groups.flatMap(([name, group]) => group.screens.flatMap((screen) => screen.styles.map((row) => [name, screen.label, row.style, row.wins, row.shown, rate(row.rate), screen.winners.find((winner) => winner.style === row.style)?.voters ?? 0]))));
  table("Decision time by screen (ms)", ["Screen", "Timed picks", "Median", "90th percentile"], insights.screens.map((screen) => [screen.label, screen.timed, screen.medianMs, screen.p90Ms]));
  table("Closest match-ups", ["Screen", "Style A", "Style B", "A wins", "B wins", "Decisions", "Skips", "Skip rate", "Median time (ms)"], insights.screens.flatMap((screen) => screen.hardest.map((row) => [screen.label, row.a, row.b, row.aWins, row.bWins, row.decisions, row.skips, rate(row.skipRate), row.medianMs])));
  table("Most one-sided match-ups", ["Screen", "Style A", "Style B", "A wins", "B wins", "Decisions", "Skips", "Skip rate", "Median time (ms)"], insights.screens.flatMap((screen) => screen.easiest.map((row) => [screen.label, row.a, row.b, row.aWins, row.bWins, row.decisions, row.skips, rate(row.skipRate), row.medianMs])));
  table("Head to head (row beat column)", ["Style", ...insights.headToHead.styles], insights.headToHead.styles.map((style, row) => [style, ...insights.headToHead.cells[row].map((cell) => (cell ? rate(cell.rate) : null))]));
  table("Head to head, decisions", ["Style", ...insights.headToHead.styles], insights.headToHead.styles.map((style, row) => [style, ...insights.headToHead.cells[row].map((cell) => (cell ? cell.decisions : null))]));
  table("Left and right", ["Side", "Picks won"], [["Left", insights.sides.left], ["Right", insights.sides.right]]);
  table("Devices", ["Device", "Voters", "Picks", "Style", "Wins", "Times shown", "Win rate"], insights.devices.flatMap((device) => device.styles.map((row) => [device.device, device.voters, device.picks, row.style, row.wins, row.shown, rate(row.rate)])));
  table("Drop-off", ["Step", "Voters"], [["Started", insights.dropOff.started], ...insights.dropOff.finishedScreen.map((count, index): Cell[] => [`Finished screen ${index + 1}`, count]), ["Entered the draw", insights.dropOff.entered]]);
  table("Picks by day (Eastern)", ["Day", "Picks", "Voters"], insights.overTime.byDay.map((row) => [row.day, row.picks, row.voters]));
  table("Picks by hour (Eastern)", ["Hour", "Picks"], insights.overTime.byHour.map((row) => [row.hour, row.picks]));
  table("Picks by time of day (Eastern)", ["Hour of day", "Picks"], insights.overTime.hourOfDay.map((count, hour) => [hour, count]));
  table("Finishing", ["Finished voters", "Median start to finish (ms)", "Average time spent choosing (ms)"], [[insights.finishing.finishers, insights.finishing.medianElapsedMs, insights.finishing.averageDecidingMs]]);
  table("Members and everyone else", ["Screen", "Favourites in common", "Members' top", "Others' top"], insights.agreement.screens.map((screen) => [screen.label, rate(screen.overlap), screen.membersTop.join(" / "), screen.othersTop.join(" / ")]));
  table("Favourites across screens", ["Voters with a favourite on every screen", "Same style on every screen", "Same style on at least two"], [[insights.consistency.voters, insights.consistency.allSame, insights.consistency.someSame]]);
  table("Most common sets of favourites", ["Favourites, in screen order", "Voters"], insights.consistency.trios.map((trio) => [trio.styles.join(" / "), trio.voters]));
  return lines.join("\n");
}
