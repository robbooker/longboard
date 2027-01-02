import type { TvVideo } from "./videoShows";

type ClosingBell = Pick<TvVideo, "title" | "tickers" | "streamUid" | "runtime" | "durationSeconds" | "posterTime" | "shortDescription" | "description"> & {
  /** The trading day, YYYY-MM-DD. It is also the address: /closing-bell/2026-12-30. */
  day: string;
};

// Add each new day at the top. The newest picture also heads the list.
const DAYS: readonly ClosingBell[] = [
  {
    day: "2026-12-31",
    title: "Four in one morning",
    tickers: ["JEM", "VIVK", "SLXN", "APVO"],
    streamUid: "6ac32825634b135e65cc9a0a40cdbf22",
    runtime: "1:22",
    durationSeconds: 82,
    posterTime: 9,
    shortDescription: "Four club posts before 10 AM Eastern. Three closed up more than 70%. One closed down 77%.",
    description: "The club posted four stocks on Thursday morning: 707 Cayman Holdings (JEM), Vivakor (VIVK), Silexion Therapeutics (SLXN) and Aptevo Therapeutics (APVO). JEM closed up 73.51%, VIVK up 84.26% and APVO up 81.36% from Wednesday’s close. SLXN was posted at $1.97 before the open and closed at $0.28, down 77.42%. Also: the last session of 2026 on Wall Street, and the S&P 500’s 6.14% gain for the year.",
  },
  {
    day: "2026-12-30",
    title: "Since when?",
    tickers: ["AKAN"],
    streamUid: "3fc3461ca66d21942542f8258fbdffbd",
    runtime: "1:17",
    durationSeconds: 77,
    posterTime: 4.5,
    shortDescription: "Akanda closed up almost 3% and down nearly 42%. Same stock, same price.",
    description: "Akanda (AKAN) finished Wednesday almost 3% above Tuesday’s close and nearly 42% below its high of the day. How can both be true? Also: a third down day in a row on Wall Street.",
  },
];

const longDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });

export const CLOSING_BELL: readonly TvVideo[] = DAYS.map(({ day, ...video }) => ({
  ...video,
  slug: day,
  date: longDay.format(new Date(`${day}T00:00:00Z`)),
  disclosure: "For education only, not investment advice. Narrated by an AI version of Rob Booker’s voice.",
}));
