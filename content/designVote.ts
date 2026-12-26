// The design vote (/design-vote): which screens are voted on, and which designs are shown for each.
// Changing this file is all it takes to open or close the vote, or to add or remove screens and
// designs. No code changes.
//
//  - DESIGN_VOTE_OPEN    false: visitors see "Voting is not open yet". Admins can still try it.
//  - DESIGN_VOTE_REVEAL  false: the thank-you page shows a voter's favourites without style names.
//  - A screen is one thing being designed (say, "The chat room on a phone"). Its label is shown.
//  - An entry is one design of one screen. Its `style` is the name of the design direction. The vote
//    is blind: `style` is never sent to the voting page, only `id` and `image`. So:
//      * `id` must say nothing about the style: use random letters and digits (a-z, 0-9, dashes).
//      * `image` is a file in public/design-vote/, named by that id, never by the style.
//  - Ids must be unique and must not be reused for a different picture once voting has started
//    (saved picks refer to them). Removing an entry or a screen is safe: its picks are left out.
//
// lib/__tests__/designVoteContent.test.ts checks this file every time the tests run.

export type DesignVoteScreen = { id: string; label: string };
export type DesignVoteEntry = { id: string; screen: string; style: string; image: string };

export const DESIGN_VOTE_OPEN = false;
export const DESIGN_VOTE_REVEAL = false;

// PLACEHOLDER set (2 screens, 3 designs each, plain colour pictures) so the page and its tests run.
export const DESIGN_VOTE_SCREENS: DesignVoteScreen[] = [
  { id: "screen-one", label: "Placeholder screen one" },
  { id: "screen-two", label: "Placeholder screen two" },
];

export const DESIGN_VOTE_ENTRIES: DesignVoteEntry[] = [
  { id: "k7q2m9", screen: "screen-one", style: "Placeholder style A", image: "/design-vote/k7q2m9.jpg" },
  { id: "t4x8rb", screen: "screen-one", style: "Placeholder style B", image: "/design-vote/t4x8rb.jpg" },
  { id: "h3n6vd", screen: "screen-one", style: "Placeholder style C", image: "/design-vote/h3n6vd.jpg" },
  { id: "p9c5wz", screen: "screen-two", style: "Placeholder style A", image: "/design-vote/p9c5wz.jpg" },
  { id: "d2j7fs", screen: "screen-two", style: "Placeholder style B", image: "/design-vote/d2j7fs.jpg" },
  { id: "m8y4gq", screen: "screen-two", style: "Placeholder style C", image: "/design-vote/m8y4gq.jpg" },
];
