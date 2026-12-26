// The words a member reads in the Goal Grid's Tips pane. Kept apart from lib/goalGrid/tips.ts so the
// page loads these few lines and not the model's instructions.
import { GOAL_GRID_QUESTION_MAX } from "@/lib/goalGrid/tipsConfig";

/** The line under the Tips heading, word for word. */
export const GOAL_GRID_TIPS_NOTICE = "Tips come from an AI model. Your grid text is sent to it to get the tips.";
export const GOAL_GRID_TIPS_OFF = "Tips are not switched on yet.";

/** What the member reads when a tips request does not work out. Plain words, never the provider's. */
export const GOAL_GRID_TIPS_MESSAGES = {
  tips_off: GOAL_GRID_TIPS_OFF,
  tips_limit_hour: "You have used your tips for this hour. Try again in a little while.",
  tips_limit_day: "You have used your tips for today. They come back tomorrow.",
  tips_busy: "Tips are busy today, try again tomorrow.",
  tips_slow: "The tips took too long to arrive. Try again in a moment.",
  tips_failed: "Tips could not be fetched just now. Your grid is fine. Try again in a moment.",
  goal_needed: "Write your main goal in the centre first.",
  area_needed: "Pick an area that has a name first.",
  question_needed: `Type a question of up to ${GOAL_GRID_QUESTION_MAX} characters.`,
  grid_needed: "Fill in a few cells first, then ask for a review.",
  invalid_request: "That request could not be read. Refresh the page and try again.",
  too_large: "That request is too large.",
} as const;
export type GoalGridTipsError = keyof typeof GOAL_GRID_TIPS_MESSAGES;
