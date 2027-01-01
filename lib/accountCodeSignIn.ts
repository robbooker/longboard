export function accountCodeSignInEnabled() {
  return process.env.CHAT_CODE_SIGNIN_ACCOUNTS === "on";
}

export function oneSignInEnabled() {
  return process.env.CHAT_ONE_SIGNIN === "on";
}
