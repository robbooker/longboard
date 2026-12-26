// The one call the Goal Grid makes to an outside service: Google's Gemini API, for Tips.
//
// The key comes from GEMINI_API_KEY and travels in the x-goog-api-key header, never in the address,
// so it cannot end up in a log line that prints a URL. The request body is the fixed instructions
// and the one JSON message built by goalGridTipsInput: the grid's text and the question, nothing
// about who the member is. Failures are reported as one of a few plain outcomes; the provider's own
// words are never passed on (they can quote the request).
import { GOAL_GRID_TIPS_INSTRUCTIONS, GOAL_GRID_TIPS_SCHEMA, goalGridTipsInput, parseGoalGridTips, type GoalGridTips, type GoalGridTipsRequest } from "@/lib/goalGrid/tips";
import { GOAL_GRID_TIPS_MODEL, GOAL_GRID_TIPS_ON, GOAL_GRID_TIPS_TIMEOUT_MS } from "@/lib/goalGrid/tipsConfig";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/** "upstream_status": the model answered with an error status (a retired model is a 404), logged with that status. "upstream_error": no answer at all. */
export type GoalGridTipsOutcome = "ok" | "off" | "timeout" | "upstream_status" | "upstream_error" | "blocked" | "bad_output";
export type GoalGridTipsAnswer = { outcome: "ok"; tips: GoalGridTips } | { outcome: Exclude<GoalGridTipsOutcome, "ok">; status?: number };

/** Whether Tips can run at all: the switch is on and a key is set. Says nothing about the key itself. */
export function goalGridTipsOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return GOAL_GRID_TIPS_ON && !!env.GEMINI_API_KEY?.trim();
}

/** The request body sent to Gemini for a tips request. Exported so a test can hold it to the letter. */
export function goalGridTipsBody(request: GoalGridTipsRequest) {
  return {
    systemInstruction: { parts: [{ text: GOAL_GRID_TIPS_INSTRUCTIONS }] },
    contents: [{ role: "user", parts: [{ text: goalGridTipsInput(request) }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: GOAL_GRID_TIPS_SCHEMA,
      temperature: 0.7,
      maxOutputTokens: 1200,
    },
  };
}

type GeminiReply = { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> }; finishReason?: string }>; promptFeedback?: { blockReason?: string } };

/** Asks the model once. Never throws: every failure is one of the outcomes. */
export async function askGoalGridTips(request: GoalGridTipsRequest, env: Readonly<Record<string, string | undefined>> = process.env): Promise<GoalGridTipsAnswer> {
  const key = env.GEMINI_API_KEY?.trim();
  if (!GOAL_GRID_TIPS_ON || !key) return { outcome: "off" };
  let response: Response;
  try {
    response = await fetch(`${GEMINI_BASE}/${GOAL_GRID_TIPS_MODEL}:generateContent`, {
      method: "POST",
      cache: "no-store",
      // The key goes to Google's address and nowhere it might point to.
      redirect: "error",
      signal: AbortSignal.timeout(GOAL_GRID_TIPS_TIMEOUT_MS),
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify(goalGridTipsBody(request)),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return { outcome: name === "TimeoutError" || name === "AbortError" ? "timeout" : "upstream_error" };
  }
  // Any status but a 2xx is a failure. Only the number is kept: the body can quote the request.
  if (!response.ok) return { outcome: "upstream_status", status: response.status };
  let reply: GeminiReply;
  try {
    reply = (await response.json()) as GeminiReply;
  } catch (error) {
    // The time limit can also run out while the answer is still arriving.
    const name = error instanceof Error ? error.name : "";
    return { outcome: name === "TimeoutError" || name === "AbortError" ? "timeout" : "bad_output" };
  }
  const candidate = reply?.candidates?.[0];
  if (reply?.promptFeedback?.blockReason || (candidate?.finishReason && ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(candidate.finishReason))) return { outcome: "blocked" };
  // An answer cut off part way (MAX_TOKENS) is not an answer.
  if (!candidate || (candidate.finishReason && candidate.finishReason !== "STOP")) return { outcome: "bad_output" };
  const parts = candidate.content?.parts;
  if (!Array.isArray(parts) || !parts.every((part) => typeof part?.text === "string")) return { outcome: "bad_output" };
  const tips = parseGoalGridTips(parts.map((part) => part.text as string).join(""), request.kind);
  return tips ? { outcome: "ok", tips } : { outcome: "bad_output" };
}
