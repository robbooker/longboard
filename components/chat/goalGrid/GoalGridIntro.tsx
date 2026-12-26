"use client";
import styles from "./goalGrid.module.css";

// The Goal Grid's "How it works": three steps and one small example. It opens by itself the first
// time a member sees an empty grid, and "Got it" puts it away for good on this device (remembered
// per member, the way the Gainers Table remembers its "About this table" bar). The "How it works"
// button beside Zoom, Print and Start over brings it back at any time.

const INTRO_STORAGE = "longboard-goal-grid-intro-v1";
const key = (accountId: string) => `${INTRO_STORAGE}:${accountId}`;

/** Has this member put the introduction away on this device? */
export function goalGridIntroDismissed(accountId: string): boolean {
  try {
    return window.localStorage.getItem(key(accountId)) === "closed";
  } catch {
    return false;
  }
}

export function dismissGoalGridIntro(accountId: string) {
  try {
    window.localStorage.setItem(key(accountId), "closed");
  } catch {
    // Private windows and blocked storage: it just isn't remembered.
  }
}

export const GOAL_GRID_INTRO_STEPS = [
  "Write one big goal in the centre square.",
  "Name up to 8 areas that goal depends on, in the squares around it.",
  "Add up to 8 small actions for each area, and tick them off as you do them.",
] as const;

export const GOAL_GRID_INTRO_EXAMPLE = { goal: "Run a 10k", areas: ["Sleep", "Food", "Training plan"], area: "Sleep", actions: ["Lights out by 10pm", "No screens in bed"] } as const;

export default function GoalGridIntro({ id, onClose }: { id: string; onClose: () => void }) {
  const example = GOAL_GRID_INTRO_EXAMPLE;
  return (
    <section id={id} className={styles.intro} aria-labelledby={`${id}-title`} data-goal-intro>
      <h2 id={`${id}-title`} className={styles.introTitle}>
        How it works
      </h2>
      <ol className={styles.introSteps}>
        {GOAL_GRID_INTRO_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className={styles.introExample} data-goal-intro-example>
        <p className={styles.introLabel}>An example</p>
        <dl>
          <div>
            <dt>Goal</dt>
            <dd>{example.goal}</dd>
          </div>
          <div>
            <dt>Areas</dt>
            <dd>{example.areas.join(", ")} and five more</dd>
          </div>
          <div>
            <dt>Actions for {example.area}</dt>
            <dd>{example.actions.join(", ")}</dd>
          </div>
        </dl>
      </div>
      <div className={styles.introFoot}>
        <p>You do not have to fill it all in at once. It saves as you type.</p>
        <button type="button" className={styles.button} data-goal-intro-close onClick={onClose}>
          Got it
        </button>
      </div>
    </section>
  );
}
