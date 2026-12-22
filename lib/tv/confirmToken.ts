// Safe to import from browser code: nothing here reaches the server-only parts of lib/tv/subscribe.ts.

/** Where this tab keeps the confirm token once it is out of the address, so a reload still works. */
export const TV_CONFIRM_TOKEN_KEY = "tv-confirm-token";

/**
 * After a confirm that worked (the TV home's ?subscribe=confirmed note): the token is used up, so
 * this tab stops keeping it. Any other outcome keeps it, so the person can go back and try again.
 */
export function forgetTvConfirmToken(storage: Pick<Storage, "removeItem"> | null | undefined): void {
  try {
    storage?.removeItem(TV_CONFIRM_TOKEN_KEY);
  } catch {
    // Storage is blocked: nothing was kept.
  }
}
