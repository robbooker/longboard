export function enabled() {
  return process.env.GAINERS_DILUTION === "1" && !!process.env.SEC_USER_AGENT?.trim();
}
