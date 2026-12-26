// The games in Games (/chat/games). Adding a game is one entry here: its card, name, line and link
// all come from it. (TypeScript then asks for its small drawing in components/chat/games/GameArt.tsx.)
// A game that is played on a page of its own lives under app/chat/games/<id>/, so its code loads
// only there and adds nothing to the chat itself.
// Nothing here touches the database or the browser, so it is safe on both sides.

export const GAMES = [
  {
    id: "crossword",
    name: "Crossword",
    description: "A new finance-flavored crossword every Sunday",
    // The weekly Crossword keeps its own page inside the chat.
    href: "/chat?page=crossword",
  },
  {
    id: "blocks",
    name: "Blocks",
    description: "Fit the falling pieces together and clear rows before the well fills up",
    href: "/chat/games/blocks",
  },
  {
    id: "backgammon",
    name: "Backgammon",
    description: "The old race around the board, played against the computer",
    href: "/chat/games/backgammon",
  },
] as const;

export type Game = (typeof GAMES)[number];
export type GameId = Game["id"];

export function gameById(id: string): Game | null {
  return GAMES.find((game) => game.id === id) ?? null;
}
