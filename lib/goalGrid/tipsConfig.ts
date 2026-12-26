// The Goal Grid's Tips: the switch and the numbers. No key is ever read or kept here.

/** The switch for Tips. false turns the Tips pane off for everyone; the grid itself keeps working. */
export const GOAL_GRID_TIPS_ON = true;

/** The Gemini model that writes the tips. */
export const GOAL_GRID_TIPS_MODEL = "gemini-3.5-flash-lite";
/** How long the model may take before the member is told to try again. */
export const GOAL_GRID_TIPS_TIMEOUT_MS = 20_000;

/** Tips requests one member may make. */
export const GOAL_GRID_TIPS_PER_HOUR = 20;
export const GOAL_GRID_TIPS_PER_DAY = 60;
/** Tips requests all members together may make in a day: the ceiling on what Tips can cost. */
export const GOAL_GRID_TIPS_TOTAL_PER_DAY = 3_000;

/** The most characters of a tips request's body, and of the member's own question. */
export const GOAL_GRID_TIPS_BODY_MAX = 32_000;
export const GOAL_GRID_QUESTION_MAX = 500;

/** The most suggestions shown from one answer, and the longest a written tip or the note may be. */
export const GOAL_GRID_TIPS_MAX_ITEMS = 8;
export const GOAL_GRID_AREA_TIP_MAX = 40;
export const GOAL_GRID_TIP_TEXT_MAX = 300;
export const GOAL_GRID_TIP_NOTE_MAX = 300;
