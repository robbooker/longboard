// The giveaway rules shown at /design-vote/rules, the date the vote and the giveaway close, and the
// switch that says the rules are final.
//
// While DESIGN_VOTE_RULES_FINAL is false the rules page says "Draft" at the top and the prize draw
// form is not shown to anyone but admins, so nothing goes public with rules Rob has not approved.
// lib/__tests__/designVoteContent.test.ts refuses "final" rules that still say PLACEHOLDER.

export const DESIGN_VOTE_RULES_FINAL = true;

/** Who runs the giveaway. Change it here and the rules follow. */
export const DESIGN_VOTE_SPONSOR = "Rob Booker";

/**
 * When the vote and the giveaway close: 11:59 PM Central Time on Friday, January 8, 2027.
 * Change it here and everything follows: the rules text, the "Voting has closed" page, and the
 * routes, which refuse picks and entries once the next minute starts.
 * Written with its offset from UTC (Central Standard Time is -06:00; in summer it is -05:00).
 */
export const DESIGN_VOTE_CLOSES_AT = "2027-01-08T23:59:00-06:00";

/** The closing time as the rules say it: "11:59 PM Central Time on Friday, January 8, 2027". */
export function designVoteClosesLabel(closesAt: string = DESIGN_VOTE_CLOSES_AT): string {
  const at = new Date(closesAt);
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options }).format(at);
  return `${part({ hour: "numeric", minute: "2-digit" })} Central Time on ${part({ weekday: "long" })}, ${part({ month: "long", day: "numeric", year: "numeric" })}`;
}

export type DesignVoteRulesSection = { title: string; paragraphs: string[] };

/** The one line above the email box on the voting page. */
export const DESIGN_VOTE_PRIZE_LINE =
  "Want to be in the draw? Two voters will each win a library of trading books worth $150.";

export const DESIGN_VOTE_RULES_TITLE = "Design Vote Giveaway: Official Rules";

export const DESIGN_VOTE_RULES: DesignVoteRulesSection[] = [
  { title: "No purchase necessary", paragraphs: ["No purchase necessary. A purchase or membership does not improve your chance of winning."] },
  { title: "Who can enter", paragraphs: ["Anyone 18 or older, where giveaways like this are allowed by law. Void where prohibited. Employees and contractors of the sponsor cannot win."] },
  { title: "How to enter", paragraphs: ["Finish the design vote at chat.robbooker.com/design-vote and enter your email address at the end. One entry per person."] },
  { title: "Entry period", paragraphs: [`From the day the vote opens until ${designVoteClosesLabel()}.`] },
  { title: "Winners", paragraphs: ["Two winners are chosen at random from all eligible entries within seven days after the entry period ends. Odds depend on the number of eligible entries."] },
  { title: "Prize", paragraphs: ["Each winner receives a collection of trading books with an approximate retail value of $150. No cash alternative. Any taxes are the winner's responsibility."] },
  { title: "Notice", paragraphs: ["Winners are contacted at the email address they entered. A winner who does not reply within 14 days forfeits the prize and another winner is drawn."] },
  { title: "Your email", paragraphs: ["Used only to run this giveaway and contact winners. Entering does not add you to any mailing list."] },
  { title: "Sponsor", paragraphs: [`${DESIGN_VOTE_SPONSOR}.`] },
];
