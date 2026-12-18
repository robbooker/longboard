// Booker Stock Club apps (Dec 18): three rows in the chat's Apps section for club members.
//  - Free Willy Indicator: Rob's TradingView indicator, its code (served by /api/chat/free-willy to
//    members only) and how to add it to a chart.
//  - The $5,000 Project: what it is; it starts January 10.
//  - Big Trades Newsletter: coming January 1, when the first issue is out.
// The words members read live here, so tests can check them. Nothing here touches the database or the
// browser, so it is safe on both sides (who has the apps: lib/clubAppsAccess.ts, server side).
export const CLUB_APP_IDS = ["free-willy", "project-5k", "big-trades"] as const;
export type ClubAppId = (typeof CLUB_APP_IDS)[number];

export function isClubAppId(value: unknown): value is ClubAppId {
  return typeof value === "string" && (CLUB_APP_IDS as readonly string[]).includes(value);
}

/** The date each upcoming item starts, for the "Coming" line. */
export const PROJECT_5K_START = "January 10";
export const BIG_TRADES_START = "January 1";

export const FREE_WILLY = {
  title: "Free Willy Indicator",
  kicker: "For TradingView",
  lede: "Willy is the indicator Rob uses on fast-moving stocks. It is a Williams %R with a few things added: where price sits in today's range and this month's range, volume against its average, and three named signals marked on the chart.",
  drawsTitle: "What it draws",
  draws: [
    { term: "Willy", text: "Where the close sits in the range of the last 21 candles. 0 is the top of the range and -100 is the bottom. The line turns teal above the surface (-20) and pink below the floor (-80)." },
    { term: "Day Willy", text: "Where the close sits in today's whole range, counted from the first pre-market candle. 0 means price is at the high of the day." },
    { term: "Month Willy", text: "Where the latest price sits in this month's range. It shows in the panel, and you can switch it on as a line." },
    { term: "Free Willy", text: "Willy was on the floor and climbs above the surface within 12 candles. It carries an \"A\" when price touched or went under the 200 SMA on the way down." },
    { term: "Splash", text: "Willy held above the surface for 5 or more candles, then fell back under it." },
    { term: "Big Splash", text: "A Splash where volume ran at least 3 times its average while Willy was above the surface." },
    { term: "The panel", text: "Top right: all three Willys, volume against its 50-candle average, which side of the Current Monthly Pivot price is on, and the Ghost Pivot." },
  ],
  stepsTitle: "Add it to your TradingView chart",
  steps: [
    "Press Copy code below.",
    "Open a chart on TradingView and open the Pine Editor at the bottom of the screen.",
    "Start a new indicator and delete the sample code that is already there.",
    "Paste the code exactly as it is, indents included.",
    "Press Save, give it a name, then press Add to chart.",
    "Use an intraday chart, such as 2 minutes, with extended hours switched on.",
  ],
  settings: "Every number above is a setting. Open the indicator's settings to change the length, the surface and floor, the candle counts and the volume multiple. Each signal can also be set as a TradingView alert.",
  codeTitle: "The code",
  note: "Willy shows where price sits in its range. It is not a buy or sell system. For education only, not a recommendation to buy or sell anything.",
} as const;

export const PROJECT_5K = {
  title: "The $5,000 Project",
  kicker: `Starts ${PROJECT_5K_START}`,
  lede: "Rob is trading a real $5,000 account, and you get to follow along: the wins, the losses and the mistakes.",
  points: [
    { term: "A real account", text: "Real money in a real brokerage account, not a paper account and not a backtest." },
    { term: "Every trade", text: "You'll see the trades Rob takes in the account, why he took them and how they turned out." },
    { term: "The mistakes too", text: "The losing trades and the bad calls stay in, so you can learn from those as well." },
  ],
  when: `It kicks off ${PROJECT_5K_START}, after the holidays. This is where you'll follow along.`,
  note: "For education only, not a recommendation to buy or sell anything. Trading involves risk of loss.",
} as const;

export const BIG_TRADES = {
  title: "Big Trades Newsletter",
  kicker: `Coming ${BIG_TRADES_START}`,
  lede: "A monthly newsletter from Rob on stocks he thinks have room for a very big move.",
  when: `The first issue comes out ${BIG_TRADES_START}, and you'll read it right here. A new issue follows each month.`,
  note: "For education only, not a recommendation to buy or sell anything.",
} as const;
