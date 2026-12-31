export function accountCodeSignInEnabled() {
  return process.env.CHAT_CODE_SIGNIN_ACCOUNTS === "on";
}
