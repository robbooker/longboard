import Link from "next/link";
import { GAMES } from "@/lib/games/registry";
import { gameLink } from "@/lib/games/returnRoom";
import type { ChatRoom } from "@/lib/publicChat";
import GameArt from "./GameArt";
import styles from "./games.module.css";

/**
 * The library: a card for each game in the registry, in its order. A game with a page of its own
 * opens by an in-app link (no whole new page). The Crossword's card is a plain link straight to the
 * puzzle in the chat, in the room the member came from: the chat reads its address as it loads.
 */
export default function GamesLibrary({ from }: { from: ChatRoom | null }) {
  return (
    <>
      <p className={styles.lede}>Pick a game. More are on the way.</p>
      <ul className={styles.grid} data-games-library>
        {GAMES.map((game) => {
          const Card = game.href.startsWith("/chat?") ? "a" : Link;
          return (
            <li key={game.id}>
              <Card className={styles.card} href={gameLink(game.href, from)} data-game-card={game.id}>
                <span className={styles.art} aria-hidden="true">
                  <GameArt id={game.id} />
                </span>
                <span className={styles.cardText}>
                  <strong>{game.name}</strong>
                  <span>{game.description}</span>
                </span>
              </Card>
            </li>
          );
        })}
      </ul>
    </>
  );
}
