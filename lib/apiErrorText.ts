/**
 * The words to show for an API answer that carries an error. Most answers carry readable words
 * in `error`. The middleware's "sign-in could not be checked" answer (503) carries a code there and
 * its plain sentence in `message`, so that one shows the sentence. Display only.
 */
export function apiErrorText(data: { error?: unknown; message?: unknown } | null | undefined): string {
  if (data?.error === "sign_in_unavailable" && typeof data.message === "string" && data.message) return data.message;
  return typeof data?.error === "string" ? data.error : String(data?.error);
}
