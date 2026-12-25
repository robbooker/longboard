/**
 * What a chat page says when the sign-in check did not let the member in and it is not a plain
 * "signed out" (that one goes to the sign-in page).
 *
 * 503 means we could not check: the database or the sign-in service did not answer. That is trouble
 * on our side, so the page says so and never blames the member's account. Anything else is a real
 * "no access" answer and keeps the wording it always had. Words only: nobody is let in by this.
 */
export type ChatAccessNotice = { title: string; body: string; trouble: boolean };

export const CHAT_TROUBLE_BODY =
  "This is a problem on our side. Your account is fine. Please try again in a few minutes.";
export const CHAT_NO_ACCESS_BODY = "Your account could not be verified. Please contact Rob Booker support.";

export function chatAccessNotice(status: number, subject: "chat" | "reader" = "chat"): ChatAccessNotice {
  if (status === 503)
    return {
      title: subject === "reader" ? "The Reader is having trouble" : "The chat is having trouble",
      body: CHAT_TROUBLE_BODY,
      trouble: true,
    };
  return {
    title: subject === "reader" ? "Reader unavailable" : "Chat access unavailable",
    body: CHAT_NO_ACCESS_BODY,
    trouble: false,
  };
}
