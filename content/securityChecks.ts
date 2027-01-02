export const released: boolean = false;

export const opening = "We check our own work every week, and we tell you what we find. Most companies keep this quiet. We would rather you see it.";

export const policy: { paragraphs: string[]; items: string[] }[] = [
  {
    paragraphs: [],
    items: [
      "Your password is never stored by us in a form anyone can read, and we never ask for it by email or chat.",
      "Your card details never touch our systems. Payments are handled by Stripe.",
      "We never sell or share your personal information.",
      "Your broker account is yours. We never place, change or cancel a trade for you.",
      "Keys and passwords for our own systems are kept out of the code.",
      "When we find a problem, we fix it first and tell you after. We never announce a hole that is still open.",
      "If something ever affects your account or your information, we will tell you directly.",
    ],
  },
];

export const weekly = [
  "Keys and passwords: none in the code, and none in its history.",
  "Your information: no member names, emails or lists where they do not belong.",
  "Who can reach what: every page and tool that needs a sign-in or an admin really checks for one.",
  "The database: every table is locked down to the people who should read it.",
  "Sign-in: limits on guessing, and links that expire.",
  "Outside services: what we send them, and that it is only what they need.",
  "The software we build on: known problems in the versions we use.",
];

export const review = "A first reviewer scans everything. A second, independent reviewer checks the first one's work and looks for what it missed. Then a person in charge decides what gets fixed and checks the fixes.";

export type SecurityEntry = {
  released: boolean;
  date: string;
  summary: string;
  looked: string[];
  found: number;
  fixed: { title: string; detail: string }[];
  open: number;
  note?: string;
};

export const entries: SecurityEntry[] = [
  {
    released: false,
    date: "2027-01-01",
    summary: "First weekly check. No keys or passwords found in the code or its history. Several things tightened.",
    looked: [
      "About 5,500 files across six projects",
      "About 4,000 past changes to the code",
      "Every page and tool that needs a sign-in",
      "Every database table and function",
    ],
    found: 17,
    fixed: [
      {
        title: "An admin tool could be used on another admin's account",
        detail: "Invitation links can no longer change an admin's account, and a link now works once only.",
      },
      {
        title: "Invitation links never expired",
        detail: "They now expire after 30 days.",
      },
      {
        title: "A private tool had no limit on wrong sign-in tries",
        detail: "Wrong tries are now counted, with a growing wait.",
      },
      {
        title: "Sign-ins on that tool lasted a year",
        detail: "They now end after 30 days and are checked on our side.",
      },
      {
        title: "A staff email address was used as a permission check",
        detail: "Permission now comes from the person's role, and the address is out of the page.",
      },
      {
        title: "A scheduled job trusted a setting without checking it was there",
        detail: "It now refuses to run without it.",
      },
      {
        title: "A status page ran outside checks for anyone who asked",
        detail: "It now answers only to us.",
      },
      {
        title: "A key travelled in web addresses to one outside service",
        detail: "It now travels in a header, where logs do not record it.",
      },
    ],
    open: 9,
    note: "The nine open items are low priority, such as tidying old scripts, and are scheduled.",
  },
];
