export type DeepDive = {
  number: number;
  slug: string;
  title: string;
  tickers: string[];
  streamUid: string;
  runtime: string;
  durationSeconds: number;
  duration: string;
  date: string;
  posterTime: number;
  shortDescription: string;
  description: string;
  disclosure: string;
  report?: { label: string; href: string; note: string };
};

// Add new videos at the top. The newest poster also heads the list.
export const DEEP_DIVES: readonly DeepDive[] = [
  {
    number: 1,
    slug: "power-solutions-vs-broadwind",
    title: "Who keeps the lights on?",
    tickers: ["PSIX", "BWEN"],
    streamUid: "28c3b15ecf54a8a419f8f6c3792f5fd0",
    runtime: "3:26",
    durationSeconds: 206.5,
    duration: "PT3M26S",
    date: "December 28, 2026",
    posterTime: 40,
    shortDescription: "Everybody wants the next great AI chip. We looked at who makes the engines in the backup generators instead.",
    description: "When a data center loses power, a generator takes over. Kate follows the money from the data center back to the engine inside that generator, and compares two companies that make the parts: Power Solutions International (PSIX) and Broadwind (BWEN).",
    disclosure: "For education only, not investment advice. Prices are from the December 24, 2026 close. Rob Booker did not own shares of either company on December 28, 2026.",
    report: {
      label: "Read the full report",
      href: "https://chat.robbooker.com/chat?page=research-broadwind-vs-power-solutions",
      note: "For Booker Stock Club members",
    },
  },
];

export const DEEP_DIVES_TAGLINE = "One stock question, followed all the way down.";
