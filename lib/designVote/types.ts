// What the voting page is sent. Types only: nothing here can carry a design's style name to the
// browser by accident. The one place a style can appear is `style` on a favourite, and the server
// fills it in only when DESIGN_VOTE_REVEAL is on (lib/designVote/ballot.ts).

/** A design as the voting page knows it: an opaque id and a picture. Never its style. */
export type PublicEntry = { id: string; image: string };

export type PublicFavourite = { screen: string; entry: PublicEntry | null; style?: string };

export type DesignVoteState = {
  /** How many screens there are to vote on. */
  screens: number;
  /** How many of them this voter has finished. */
  completed: number;
  done: boolean;
  /** The pair to choose between now; null when done. */
  turn: { screenId: string; screenLabel: string; screenNumber: number; pick: number; picks: number; left: PublicEntry; right: PublicEntry } | null;
  /** The voter's own favourite for each finished screen. */
  favourites: PublicFavourite[];
  /** The prize draw: whether this visitor may be shown the form, and whether they are already in. */
  draw: { offered: boolean; entered: boolean; prizeLine: string };
};
