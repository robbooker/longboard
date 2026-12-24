import { GAMES } from "@/lib/games/registry";
import GameArt from "./GameArt";
import styles from "./games.module.css";

/** The library: a card for each game in the registry, in its order. */
export default function GamesLibrary() {
  return (
    <>
      <p className={styles.lede}>Pick a game. More are on the way.</p>
      <ul className={styles.grid} data-games-library>
        {GAMES.map((game) => (
          <li key={game.id}>
            <a className={styles.card} href={game.href} data-game-card={game.id}>
              <span className={styles.art} aria-hidden="true">
                <GameArt id={game.id} />
              </span>
              <span className={styles.cardText}>
                <strong>{game.name}</strong>
                <span>{game.description}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
