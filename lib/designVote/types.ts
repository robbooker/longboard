// What the voting page is sent. Types only: nothing here can carry a design's code name to the
// browser by accident. The one place a name can appear is `style` inside `finale`, and the server
// fills `finale` in only for a voter who has finished every screen (lib/designVote/ballot.ts), and
// puts names in it only when DESIGN_VOTE_REVEAL is on.

/** A design as the voting page knows it: an opaque id and a picture. Never its name. */
export type PublicEntry = { id: string; image: string };

/** A design on the finished page: the same, plus its code name when the reveal switch is on. */
export type RevealedEntry = PublicEntry & { style?: string };
export type GalleryEntry = RevealedEntry & { mark: "favourite" | "runner-up" | null };

/** The size of a screen's pictures, in pixels: the page keeps that shape free before a picture arrives. */
export type PictureShape = { width: number; height: number };

export type FinaleScreen = {
  id: string;
  label: string;
  shape: PictureShape;
  /** The design left at the end, when the last pair was a real choice. */
  favourite: RevealedEntry | null;
  /** The designs knocked out last: the final's loser, then the semi-final's. */
  runnersUp: RevealedEntry[];
  /** Every design of the screen, for "See all the designs". */
  all: GalleryEntry[];
};

export type DesignVoteState = {
  /**
   * True while the vote is closed and an admin is trying it: nothing is saved. The page holds the
   * picks itself and sends them back with each new one.
   */
  preview: boolean;
  /** How many screens there are to vote on. */
  screens: number;
  /** How many of them this voter has finished. */
  completed: number;
  done: boolean;
  /** Finished, but every pick was a skip: no names, no totals, only "Pick at least one design to see the results." */
  skippedAll: boolean;
  /** The pair to choose between now; null when done. */
  turn: { screenId: string; screenLabel: string; screenNumber: number; pick: number; picks: number; shape: PictureShape; left: PublicEntry; right: PublicEntry } | null;
  /** The finished page: null until this voter has finished every screen. */
  finale: FinaleScreen[] | null;
  /** The prize draw: whether this visitor may be shown the form, and whether they are already in. */
  draw: { offered: boolean; entered: boolean; prizeLine: string };
  /**
   * The quiet "Want to use the Booker App?" card: where its button goes. Null while voting, when
   * the card is switched off, and for a signed-in member who already has the club.
   */
  offer: { href: string } | null;
  /** Whether this voter has already answered "What made you choose the ones you did?". */
  commented: boolean;
};
