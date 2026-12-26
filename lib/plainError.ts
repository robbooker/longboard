// What a route sends back when something on our side fails: a short code and one plain sentence.
// The real reason (database or upstream error text, with its table, column and constraint names)
// goes to the server log only. No imports, no database, no network.

export const PLAIN_ERROR_MESSAGE = "Something went wrong on our side. Please try again.";

function reasonText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === "object" && typeof (cause as { message?: unknown }).message === "string") return (cause as { message: string }).message;
  return typeof cause === "string" ? cause : "unknown";
}

/** Log the real reason on the server and return { error: code, message: plain sentence } for the caller. */
export function plainErrorBody(scope: string, code: string, cause: unknown): { error: string; message: string } {
  console.error(`[${scope}] ${code}: ${reasonText(cause).slice(0, 500)}`);
  return { error: code, message: PLAIN_ERROR_MESSAGE };
}

/** The same for routes whose pages show the `error` field itself: { error: plain sentence }. */
export function plainErrorOnly(scope: string, code: string, cause: unknown): { error: string } {
  console.error(`[${scope}] ${code}: ${reasonText(cause).slice(0, 500)}`);
  return { error: PLAIN_ERROR_MESSAGE };
}
