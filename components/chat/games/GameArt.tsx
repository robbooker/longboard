import type { ReactNode } from "react";
import type { GameId } from "@/lib/games/registry";
import styles from "./games.module.css";

// Each game's small picture on its card, drawn here in SVG (no image files). The colours are the
// chat look's own, through the classes in games.module.css, so every theme gets a picture in its palette.

const sq = (x: number, y: number, cls: string, key: string, size = 18) => <rect key={key} x={x} y={y} width={size - 2} height={size - 2} rx={3} className={cls} />;

function CrosswordArt() {
  const dark = new Set(["0-3", "1-1", "2-4", "3-0", "3-2", "4-3"]);
  const cells: ReactNode[] = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) cells.push(<rect key={`${r}-${c}`} x={36 + c * 18} y={7 + r * 18} width={17} height={17} rx={1.5} className={dark.has(`${r}-${c}`) ? styles.artInk : styles.artPaper} />);
  return (
    <svg viewBox="0 0 160 104" role="presentation">
      {cells}
      <rect x={36} y={43} width={17} height={17} rx={1.5} className={styles.artAccent} />
      <path d="M41 56 l3.5 -9 l3.5 9 M42.4 53 h4.2" className={styles.artStroke} />
    </svg>
  );
}

function BlocksArt() {
  // A few pieces settled in a well, one on its way down.
  const settled: Array<[number, number, string]> = [
    [0, 4, styles.artA], [1, 4, styles.artA], [2, 4, styles.artB], [3, 4, styles.artB], [5, 4, styles.artC],
    [0, 3, styles.artA], [2, 3, styles.artB], [3, 3, styles.artD], [5, 3, styles.artC], [4, 4, styles.artD], [3, 2, styles.artD], [5, 2, styles.artC],
  ];
  const falling: Array<[number, number]> = [[1, 0], [2, 0], [3, 0], [2, 1]];
  return (
    <svg viewBox="0 0 160 104" role="presentation">
      <rect x={24} y={4} width={112} height={96} rx={6} className={styles.artWell} />
      {settled.map(([x, y, cls]) => sq(27 + x * 18, 9 + y * 18, cls, `s${x}-${y}`))}
      {falling.map(([x, y]) => sq(27 + x * 18, 9 + y * 18, styles.artE, `f${x}-${y}`))}
    </svg>
  );
}

function BackgammonArt() {
  const points: ReactNode[] = [];
  for (let i = 0; i < 6; i++) {
    const x = 22 + i * 20;
    points.push(<path key={`t${i}`} d={`M${x} 8 h16 l-8 40 z`} className={i % 2 ? styles.artPointA : styles.artPointB} />);
    points.push(<path key={`b${i}`} d={`M${x} 96 h16 l-8 -40 z`} className={i % 2 ? styles.artPointB : styles.artPointA} />);
  }
  return (
    <svg viewBox="0 0 160 104" role="presentation">
      <rect x={16} y={4} width={128} height={96} rx={6} className={styles.artWell} />
      {points}
      <circle cx={30} cy={17} r={7.5} className={styles.artCheckerDark} />
      <circle cx={30} cy={32} r={7.5} className={styles.artCheckerDark} />
      <circle cx={110} cy={17} r={7.5} className={styles.artCheckerLight} />
      <circle cx={50} cy={87} r={7.5} className={styles.artCheckerLight} />
      <circle cx={50} cy={72} r={7.5} className={styles.artCheckerLight} />
      <circle cx={130} cy={87} r={7.5} className={styles.artCheckerDark} />
      <rect x={82} y={43} width={18} height={18} rx={4} className={styles.artDie} />
      <circle cx={87} cy={48} r={1.8} className={styles.artPip} />
      <circle cx={95} cy={56} r={1.8} className={styles.artPip} />
      <circle cx={91} cy={52} r={1.8} className={styles.artPip} />
    </svg>
  );
}

/** One drawing per game: TypeScript fails here until a new game in the registry has one. */
const ART: Record<GameId, () => ReactNode> = {
  crossword: CrosswordArt,
  blocks: BlocksArt,
  backgammon: BackgammonArt,
};

export default function GameArt({ id }: { id: GameId }) {
  const Art = ART[id];
  return <Art />;
}
