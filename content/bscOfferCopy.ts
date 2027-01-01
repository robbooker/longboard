// EVERY WORD MEMBERS READ for the Booker Stock Club apps and the TV Training Library, in one place
// (Dec 18), so Liz can review and edit the offer copy here without touching the code around it.
//
// Used by: the chat's Apps rows (lib/chatApps.ts), the app pages (components/chat/clubApps), and the
// Training Library band on Rob Booker TV (components/tv/TvTraining.tsx).
// House rules (checked by lib/__tests__/clubApps.test.ts): no em dashes, never "live" for anything
// pre-recorded, and no claims that the indicator's signals work or make money.

/** The three rows in the chat's Apps section: name, the square mark's letters, the picker's one line. */
export const CLUB_APP_ROWS = {
  "free-willy": { label: "Free Willy Indicator", initials: "FW", description: "Rob's TradingView indicator and how to add it to your chart" },
  "project-5k": { label: "The $5,000 Project", initials: "5K", description: "Rob trades a real $5,000 account. Starts January 10" },
  "big-trades": { label: "Big Trades Newsletter", initials: "BT", description: "Inner Circle newsletter. First issue in January" },
} as const;

/** Free Willy Indicator page. */
export const FREE_WILLY = {
  title: "Free Willy Indicator",
  kicker: "For TradingView",
  lede: "A Williams %R for fast-moving stocks, with Rob's additions: today's range, this month's range, volume, and three named signals.",
  stepsTitle: "Add it to your TradingView chart",
  steps: [
    "Press Copy code below.",
    "Open a chart on TradingView and open the Pine Editor at the bottom of the screen.",
    "Start a new indicator and delete the sample code that is already there.",
    "Paste the code exactly as it is, indents included.",
    "Press Save, give it a name, then press Add to chart.",
    "Use an intraday chart, such as 2 minutes, with extended hours switched on.",
  ],
  drawsTitle: "What it draws",
  draws: [
    { term: "Willy", text: "Where the close sits in the range of the last 21 candles. 0 is the top of the range and -100 is the bottom. The line turns teal above the surface (-20) and pink below the floor (-80)." },
    { term: "Day Willy", text: "Where the close sits in today's whole range, counted from the first pre-market candle." },
    { term: "Month Willy", text: "Where the latest price sits in this month's range. Shown in the panel; it can be switched on as a line." },
    { term: "Free Willy", text: "Marked when Willy goes from below the floor to above the surface within 12 candles. Marked \"A\" when price touched or went under the 200 SMA on the way down." },
    { term: "Splash", text: "Marked when Willy held above the surface for 5 or more candles, then fell back under it." },
    { term: "Big Splash", text: "A Splash where volume was at least 3 times its average while Willy was above the surface." },
    { term: "The panel", text: "Top right: the three Willys, volume against its 50-candle average, which side of the Current Monthly Pivot price is on, and the Ghost Pivot." },
  ],
  settings: "Every number above is a setting you can change in the indicator's settings. Each signal can also be set as a TradingView alert.",
  codeTitle: "The code",
  copyButton: "Copy code",
  copiedButton: "Copied",
  copiedStatus: "The code is on your clipboard. Paste it into the Pine Editor.",
  copyFailedStatus: "The code is selected below. Copy it with your keyboard or a long press.",
  codeLoading: "Loading the code…",
  codeDenied: "The indicator is part of the Booker Stock Club.",
  codeError: "The code didn't load. Please try again in a minute.",
  note: "Willy shows where price sits in its range. It is not a buy or sell system. For education only, not a recommendation to buy or sell anything.",
} as const;

/** The $5,000 Project page. */
export const PROJECT_5K = {
  title: "The $5,000 Project",
  kicker: "Starts January 10",
  lede: "Rob trades a real $5,000 account, and members follow along: the wins, the losses and the mistakes.",
  when: "It starts January 10, after the holidays.",
  note: "For education only, not a recommendation to buy or sell anything. Trading involves risk of loss.",
} as const;

/** Big Trades Newsletter page (Inner Circle members). */
export const BIG_TRADES = {
  title: "Big Trades Newsletter",
  kicker: "Coming in January",
  lede: "Rob's monthly newsletter for Inner Circle members.",
  when: "The first issue comes out in January.",
  /** The small line above the title once an issue is out. */
  outKicker: "For Inner Circle members",
  issuesTitle: "Issues",
  notReleased: "Not released: admins only",
  back: "← Big Trades",
  loading: "Getting the issues…",
  listError: "Could not get the issues.",
  tryAgain: "Try again",
  signedOut: "You are signed out. Sign in to chat again to read this issue.",
  noAccess: "Big Trades is for Inner Circle members.",
  missing: "This issue is not available.",
  note: "For education only, not a recommendation to buy or sell anything.",
} as const;

/** The Training Library band on Rob Booker TV's home page. */
export const TV_TRAINING = {
  title: "Training Library",
  coming: "Coming in January",
  description: "Training videos from Rob on entries, exits, risk and trade selection.",
  when: "The first videos go up in January. No sign-in needed to watch.",
  topics: ["Entries", "Exits", "Risk", "Trade selection"],
} as const;
