// Rob Booker TV (tv.robbooker.com): "A Brief History of Financial Tomfoolery", Season 1.
// Text comes from Rob's show metadata (financial-tomfoolery-metadata.json). Each episode adds its
// Cloudflare Stream video (public playback), its chapters and the second its card picture is taken from.

export type TvChapter = {
  /** Second the chapter starts at. */
  start: number;
  title: string;
};

export type TvEpisode = {
  /** S01E01-style id from the metadata. */
  id: string;
  number: number;
  title: string;
  slug: string;
  subject: string;
  setting: string;
  /** "4:34" */
  runtime: string;
  durationSeconds: number;
  /** ISO 8601 duration, e.g. "PT4M34S". */
  duration: string;
  shortDescription: string;
  description: string;
  metaTitle: string;
  metaDescription: string;
  tags: string[];
  contentNote?: string;
  /** Cloudflare Stream video id. */
  streamUid: string;
  /** Second of the video used for the episode's picture (cards, details box, episode share picture). */
  posterTime: number;
  /** Second of the video used for the home page hero still (and the home page's share picture). */
  heroTime: number;
  /**
   * Second the end credits start: the "Up next" card (next episode, with a countdown to the end of
   * the video) appears here. Null or missing: the card shows for the last 15 seconds.
   */
  creditsAtSeconds?: number | null;
  chapters: TvChapter[];
};

export type TvSeason = {
  number: number;
  title: string;
  description: string;
};

export type TvSeries = {
  title: string;
  host: string;
  language: string;
  genres: string[];
  tagline: string;
  description: string;
};

export const TV_SERIES: TvSeries = {
  title: "A Brief History of Financial Tomfoolery",
  host: "Rob Booker",
  language: "en-US",
  genres: ["Documentary", "Financial history", "Comedy"],
  tagline: "The stock market has always been like this.",
  description:
    "Short seller Rob Booker digs through old newspapers, trading records and the occasional page of spectacularly bad handwriting to find out how people made fortunes on the stock market, how they lost them, and why they went back on Monday.",
};

export const TV_SEASON: TvSeason = {
  number: 1,
  title: "Short Selling",
  description:
    "What happens when you sell something you don’t own? In Season One, Rob follows short sellers from the Amsterdam spice trade to the fight over Herbalife. Each one has a plan. Unfortunately, so does the person on the other side of the trade.",
};

export const TV_EPISODES: readonly TvEpisode[] = [
  {
    id: "S01E01",
    number: 1,
    title: "The Man Who Sold Something He Didn’t Have",
    slug: "isaac-le-maire",
    subject: "Isaac Le Maire",
    setting: "Amsterdam, 1610",
    runtime: "4:34",
    durationSeconds: 274,
    duration: "PT4M34S",
    shortDescription:
      "Isaac Le Maire sold shares he didn’t own. Then the buyer wanted to know what had happened to his pepper.",
    description:
      "In 1610, a notary paid Dutch merchant Isaac Le Maire a visit. Isaac had agreed to sell shares in the Dutch East India Company. Before he delivered them, the company offered shareholders a dividend in pepper. So who got the pepper? Rob follows the paperwork behind one of the earliest short-selling campaigns and discovers just how complicated a perfectly reasonable question can get.",
    metaTitle: "Isaac Le Maire and the Origins of Short Selling | Rob Booker",
    metaDescription:
      "In 1610, Isaac Le Maire sold shares he didn’t own. Rob Booker traces an early short sale through Dutch trading records and a dispute over pepper.",
    tags: ["Isaac Le Maire", "Dutch East India Company", "VOC", "Amsterdam", "Short selling", "Dividends"],
    streamUid: "a3a31fd2d742e9a5f1448753eef8c231",
    posterTime: 30,
    heroTime: 30,
    creditsAtSeconds: null,
    chapters: [
      { start: 0, title: "What is short selling" },
      { start: 30, title: "A visit from the notary" },
      { start: 68, title: "How a short sale works" },
      { start: 131, title: "The mace dividend" },
      { start: 188, title: "An early short squeeze" },
    ],
  },
  {
    id: "S01E02",
    number: 2,
    title: "The Man They Couldn’t Squeeze",
    slug: "jacob-little",
    subject: "Jacob Little",
    setting: "Wall Street, 1850s",
    runtime: "6:58",
    durationSeconds: 418,
    duration: "PT6M58S",
    shortDescription:
      "A group of Wall Street traders bought up the shares Jacob Little needed to deliver. Then he arrived carrying a bag.",
    description:
      "A group of speculators known as the Happy Family had a plan to bankrupt Jacob Little, the Great Bear of Wall Street. He’d promised to deliver shares of the Erie Railroad, and they intended to be the only people who could sell them to him. Rob explains the trap with ten imaginary railroad shares and two increasingly irritated men. Then it’s delivery day, and Jacob walks in with a bag.",
    metaTitle: "Jacob Little and the Erie Railroad Short Squeeze | Rob Booker",
    metaDescription:
      "How did Jacob Little escape a Wall Street corner? Rob Booker explains the Erie Railroad short squeeze, ten imaginary shares and one very real bag.",
    tags: ["Jacob Little", "Erie Railroad", "Wall Street", "Short squeeze", "Market corners", "Forward contracts"],
    streamUid: "f2c15746a89053935b7f384e3ea50e99",
    posterTime: 3,
    heroTime: 3,
    creditsAtSeconds: null,
    chapters: [
      { start: 0, title: "Meet Jacob Little" },
      { start: 41, title: "The Great Bear of Wall Street" },
      { start: 81, title: "Cornering the Erie" },
      { start: 108, title: "How a corner works" },
      { start: 234, title: "Showdown on Wall Street" },
      { start: 278, title: "What was in the bag" },
      { start: 379, title: "The mystery of the speculator" },
    ],
  },
  {
    id: "S01E03",
    number: 3,
    title: "The Man Who Was Asked to Stop",
    slug: "jesse-livermore",
    subject: "Jesse Livermore",
    setting: "Boston and New York, 1890s–1940",
    runtime: "13:20",
    durationSeconds: 800,
    duration: "PT13M20S",
    shortDescription:
      "During the Panic of 1907, a banker reportedly asked Jesse Livermore to stop selling stocks. For the good of the country.",
    description:
      "Jesse Livermore went from writing stock prices on a Boston chalkboard to making a fortune betting against Wall Street. But did he really make $100 million in the crash of 1929? Rob finds two accounts that disagree rather spectacularly. In Jesse’s own book, he finds a question much closer to home. Once you’ve made the money, why is it so hard to take it out of your trading account?",
    metaTitle: "Jesse Livermore and the $100 Million Question | Rob Booker",
    metaDescription:
      "Did Jesse Livermore make $100 million in 1929? Rob Booker examines conflicting accounts and the trader’s own words about keeping a fortune.",
    tags: [
      "Jesse Livermore",
      "Panic of 1907",
      "1929 stock market crash",
      "Bucket shops",
      "Trading psychology",
      "Franklin D. Roosevelt",
    ],
    contentNote: "Brief, non-graphic mention of suicide.",
    streamUid: "267d879ff8d15abf7520ea57a2bc1839",
    posterTime: 704,
    // The 704 s frame has a cream side panel; the hero uses the full-frame Lower Broadway 1902 street scene.
    heroTime: 20,
    creditsAtSeconds: null,
    chapters: [
      { start: 0, title: "The Panic of 1907" },
      { start: 54, title: "The Boy Plunger" },
      { start: 93, title: "The bucket shops" },
      { start: 175, title: "Slippage" },
      { start: 354, title: "Asked to stop" },
      { start: 470, title: "The crash of 1929" },
      { start: 532, title: "The $100 million question" },
      { start: 674, title: "Taking the money out" },
    ],
  },
  {
    id: "S01E04",
    number: 4,
    title: "The Company Has No Clothes",
    slug: "enron",
    subject: "Jim Chanos and Enron",
    setting: "Houston, 2000–2001",
    runtime: "6:20",
    durationSeconds: 380,
    duration: "PT6M20S",
    shortDescription:
      "Enron found a way to make money that skipped the tedious part: actually making it. Then a short seller read the annual report.",
    description:
      "In 2000, Enron was one of the most admired companies in America. Short seller Jim Chanos wanted to know when, exactly, it earned its money. Rob explains mark-to-market accounting with a ten-year employment contract and one very unimpressed wife, follows Chanos through Enron’s annual report, and meets a chief financial officer who was occasionally on both sides of the same deal. Then Enron goes bankrupt, and Rob turns to a man who had already earned his money.",
    metaTitle: "Jim Chanos, Enron and Mark-to-Market Accounting | Rob Booker",
    metaDescription:
      "How did Jim Chanos spot trouble at Enron? Rob Booker explains mark-to-market accounting, Andrew Fastow’s LJM deals and what the collapse cost one retired employee.",
    tags: ["Enron", "Jim Chanos", "Mark-to-market accounting", "Andrew Fastow", "Short selling", "Accounting scandals"],
    streamUid: "dabe0c1e515afdfa03151e2473fc4457",
    // The opening shot of the Enron towers at night, before the "Houston, Texas / 2000" label appears.
    posterTime: 1,
    heroTime: 1,
    creditsAtSeconds: null,
    chapters: [
      { start: 0, title: "The most admired company in America" },
      { start: 46, title: "A question about timing" },
      { start: 68, title: "An exceptionally good Monday" },
      { start: 104, title: "Mark-to-market accounting" },
      { start: 155, title: "Reading the 10-K" },
      { start: 193, title: "Andrew Fastow meets Andrew Fastow" },
      { start: 256, title: "Right, and still losing" },
      { start: 279, title: "The correction" },
      { start: 320, title: "Charles Prestwood" },
    ],
  },
  {
    id: "S01E05",
    number: 5,
    title: "The Death Blow",
    slug: "herbalife",
    subject: "Bill Ackman and Herbalife",
    setting: "New York, 2012–2018",
    runtime: "7:38",
    durationSeconds: 458,
    duration: "PT7M38S",
    shortDescription:
      "Bill Ackman gave a speech he said would be Herbalife’s death blow. By the end of the day, the stock was up about 25 percent.",
    description:
      "Hedge fund manager Bill Ackman bet about a billion dollars that Herbalife was going to zero. Then Carl Icahn called in. Rob follows twelve cans of powder to somebody’s sister, works out what a 25 percent rally does to a short seller, and reads what the Federal Trade Commission had to say about how much people really made. At the start, he wants to know who was having lunch. By the end, he has a better question.",
    metaTitle: "Bill Ackman, Herbalife and the Billion-Dollar Short | Rob Booker",
    metaDescription:
      "Bill Ackman bet about a billion dollars against Herbalife. Rob Booker explains the short, the phone call from Carl Icahn and what the FTC found.",
    tags: ["Bill Ackman", "Herbalife", "Carl Icahn", "Pershing Square", "Short selling", "Federal Trade Commission"],
    streamUid: "b355ac6221db5b64ddefbcae1916578b",
    // The milkshake on the diner table: "Who, ultimately, was having lunch?"
    posterTime: 91,
    heroTime: 91,
    // The credits (6:45) are followed by one more scene with Carl Icahn; its last line ends at 7:31.
    creditsAtSeconds: 451,
    chapters: [
      { start: 0, title: "The speech" },
      { start: 49, title: "Liquid lunch" },
      { start: 93, title: "Twelve cans of powder" },
      { start: 133, title: "A billion dollars against Herbalife" },
      { start: 194, title: "Carl Icahn calls in" },
      { start: 236, title: "When a short goes up" },
      { start: 294, title: "What the FTC found" },
      { start: 348, title: "Who paid for lunch" },
      { start: 425, title: "One more thing about Carl" },
    ],
  },
];

/** The picture for the series band: Episode 2's bag ("What was in the bag"). */
export const TV_SERIES_PICTURE = { slug: "jacob-little", time: 281 } as const;
