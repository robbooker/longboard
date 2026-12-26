// The giveaway rules shown at /design-vote/rules, and the switch that says they are final.
//
// EVERYTHING marked PLACEHOLDER below is a draft for Rob and Liz to finish. While
// DESIGN_VOTE_RULES_FINAL is false the rules page says "Draft" at the top and the prize draw form
// is not shown to anyone but admins, so nothing goes public with draft rules.
// Set DESIGN_VOTE_RULES_FINAL to true only when every PLACEHOLDER has been replaced
// (lib/__tests__/designVoteContent.test.ts refuses "final" rules that still say PLACEHOLDER).

export const DESIGN_VOTE_RULES_FINAL = false;

export type DesignVoteRulesSection = { title: string; paragraphs: string[] };

/** The one line above the email box on the voting page. */
export const DESIGN_VOTE_PRIZE_LINE =
  "Want to be in the draw? Two voters will each win a library of trading books worth $150.";

export const DESIGN_VOTE_RULES: DesignVoteRulesSection[] = [
  {
    title: "No purchase necessary",
    paragraphs: [
      "PLACEHOLDER: No purchase or payment of any kind is needed to enter or to win. Buying something does not improve your chances.",
    ],
  },
  {
    title: "Who can enter",
    paragraphs: [
      "PLACEHOLDER: Who may enter (age, where they live, one entry per person) and who may not (for example staff and their families). Void where prohibited.",
    ],
  },
  {
    title: "Entry dates",
    paragraphs: ["PLACEHOLDER: The date and time entries open, and the date and time they close, with the time zone."],
  },
  {
    title: "How to enter",
    paragraphs: [
      "PLACEHOLDER: Vote on every screen at /design-vote, then enter your email address in the draw form. One entry per person and per email address.",
    ],
  },
  {
    title: "How the winners are chosen",
    paragraphs: [
      "PLACEHOLDER: Two winners are drawn at random from the voters who finished every screen and entered an email address. Say when the draw takes place. Which designs you voted for makes no difference to your chances.",
    ],
  },
  {
    title: "The prize",
    paragraphs: [
      "PLACEHOLDER: Each of the two winners receives a library of trading books with an approximate value of $150. List what is in it, and say whether it is posted or digital, and to which countries.",
    ],
  },
  {
    title: "How winners are told",
    paragraphs: [
      "PLACEHOLDER: Winners are contacted at the email address they entered, by when, how long they have to answer, and what happens if they do not.",
    ],
  },
  {
    title: "Your email address",
    paragraphs: [
      "PLACEHOLDER: The email address you enter is used only to run this draw and to contact the winners. Entering does not add you to any mailing list.",
    ],
  },
  {
    title: "Sponsor",
    paragraphs: ["PLACEHOLDER: The sponsor's legal name and address."],
  },
];
