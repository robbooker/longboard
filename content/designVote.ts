// The design vote (/design-vote): which screens are voted on, and which designs are shown for each.
// Changing this file is all it takes to open or close the vote, or to add or remove screens and
// designs. No code changes.
//
//  - DESIGN_VOTE_OPEN    false: visitors see "Voting is not open yet". Admins get a preview that
//    saves nothing. The vote also closes by itself at DESIGN_VOTE_CLOSES_AT (content/designVoteRules.ts).
//  - DESIGN_VOTE_REVEAL  true: a voter who has finished every screen is shown the code names on
//    the finished page. False: no names even there. Nobody gets a name before they finish.
//  - A screen is one thing being designed (say, "The chat room on a phone"). Its label is shown.
//    `width` and `height` are the size of its pictures in pixels (every picture of a screen is
//    the same size). The page keeps that shape free for a picture before it arrives, so the
//    buttons under it never move while it loads.
//  - An entry is one design of one screen. Its `style` is the code name of the design direction:
//    a neutral tree name (Alder, Hazel, ...), never a brand or a description, here or anywhere
//    else in the repo. The vote is blind: while a voter is voting only `id` and `image` are sent. So:
//      * `id` must say nothing about the style: use random letters and digits (a-z, 0-9, dashes).
//      * `image` is a file in public/design-vote/, named by that id, never by the style.
//  - Ids must be unique and must not be reused for a different picture once voting has started
//    (saved picks refer to them). Removing an entry or a screen is safe: its picks are left out.
//
// lib/__tests__/designVoteContent.test.ts checks this file every time the tests run.

export type DesignVoteScreen = { id: string; label: string; width: number; height: number };
export type DesignVoteEntry = { id: string; screen: string; style: string; image: string };

export const DESIGN_VOTE_OPEN = true;
export const DESIGN_VOTE_REVEAL = true;

// The quiet card at the very end of the finished page ("Want to use the Booker App?"). Never shown
// before or during voting, not shown to a signed-in member who already has the club, and gone once the
// briefing it links to has closed (lib/designVote/flags.ts), because the vote runs longer than the briefing.
// The utm_ tags credit a sign-up that starts here to the vote: "design_vote" on the registrations page.
export const DESIGN_VOTE_OFFER_ON = true;
export const DESIGN_VOTE_OFFER_URL = "/webinar?utm_source=robbooker&utm_medium=design_vote&utm_campaign=second_paycheck_20261218&utm_content=design_vote";

export const DESIGN_VOTE_SCREENS: DesignVoteScreen[] = [
  { id: "room", label: "The main room, on a computer", width: 1600, height: 1000 },
  { id: "six", label: "Six rooms at once", width: 1600, height: 1000 },
  { id: "phone-room", label: "The main room, on a phone", width: 585, height: 1266 },
];

// Ten designs a screen, so nine picks a screen and 27 in all.
export const DESIGN_VOTE_ENTRIES: DesignVoteEntry[] = [
  { id: "d7f6485310", screen: "room", style: "Juniper", image: "/design-vote/d7f6485310.jpg" },
  { id: "dbe49f1025", screen: "six", style: "Juniper", image: "/design-vote/dbe49f1025.jpg" },
  { id: "da72eda79b", screen: "phone-room", style: "Juniper", image: "/design-vote/da72eda79b.jpg" },
  { id: "dec52e7043", screen: "room", style: "Cedar", image: "/design-vote/dec52e7043.jpg" },
  { id: "d1d69e8939", screen: "six", style: "Cedar", image: "/design-vote/d1d69e8939.jpg" },
  { id: "d54176b1d3", screen: "phone-room", style: "Cedar", image: "/design-vote/d54176b1d3.jpg" },
  { id: "d0ff02abda", screen: "room", style: "Hazel", image: "/design-vote/d0ff02abda.jpg" },
  { id: "d9fc031d28", screen: "six", style: "Hazel", image: "/design-vote/d9fc031d28.jpg" },
  { id: "da0e5a5947", screen: "phone-room", style: "Hazel", image: "/design-vote/da0e5a5947.jpg" },
  { id: "d3ee3039e6", screen: "room", style: "Elm", image: "/design-vote/d3ee3039e6.jpg" },
  { id: "d8fd835f7e", screen: "six", style: "Elm", image: "/design-vote/d8fd835f7e.jpg" },
  { id: "d828d744ae", screen: "phone-room", style: "Elm", image: "/design-vote/d828d744ae.jpg" },
  { id: "d8eb3e92ce", screen: "room", style: "Maple", image: "/design-vote/d8eb3e92ce.jpg" },
  { id: "d69cdbdd71", screen: "six", style: "Maple", image: "/design-vote/d69cdbdd71.jpg" },
  { id: "d1ae4ab9bf", screen: "phone-room", style: "Maple", image: "/design-vote/d1ae4ab9bf.jpg" },
  { id: "d11146857a", screen: "room", style: "Rowan", image: "/design-vote/d11146857a.jpg" },
  { id: "d44ae979e9", screen: "six", style: "Rowan", image: "/design-vote/d44ae979e9.jpg" },
  { id: "da28aa32d6", screen: "phone-room", style: "Rowan", image: "/design-vote/da28aa32d6.jpg" },
  { id: "dbab17ca27", screen: "room", style: "Alder", image: "/design-vote/dbab17ca27.jpg" },
  { id: "d9205c0d17", screen: "six", style: "Alder", image: "/design-vote/d9205c0d17.jpg" },
  { id: "d7e703c08a", screen: "phone-room", style: "Alder", image: "/design-vote/d7e703c08a.jpg" },
  { id: "d6d2a60135", screen: "room", style: "Willow", image: "/design-vote/d6d2a60135.jpg" },
  { id: "dad082e911", screen: "six", style: "Willow", image: "/design-vote/dad082e911.jpg" },
  { id: "d53463708f", screen: "phone-room", style: "Willow", image: "/design-vote/d53463708f.jpg" },
  { id: "d733b12940", screen: "room", style: "Linden", image: "/design-vote/d733b12940.jpg" },
  { id: "d9f965a57e", screen: "six", style: "Linden", image: "/design-vote/d9f965a57e.jpg" },
  { id: "d3586288fa", screen: "phone-room", style: "Linden", image: "/design-vote/d3586288fa.jpg" },
  { id: "de35b96e23", screen: "room", style: "Aspen", image: "/design-vote/de35b96e23.jpg" },
  { id: "d394c4c5c6", screen: "six", style: "Aspen", image: "/design-vote/d394c4c5c6.jpg" },
  { id: "de6f86a02d", screen: "phone-room", style: "Aspen", image: "/design-vote/de6f86a02d.jpg" },
];
