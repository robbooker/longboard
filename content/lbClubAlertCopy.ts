// Every word of the Booker Stock Club alert copy that is posted in the LB room (room "main").
// Edit the wording here; the logic is lib/lbClubAlertRepost.ts and reads nothing else for text.
// Rules, enforced by lib/__tests__/lbClubAlertRepost.test.ts: no em dashes, never the word
// "live", and no claim that the rule works or makes money.
export const LB_CLUB_ALERT_COPY = {
  /** First line. TICKER is replaced by the stock's symbol. */
  headline: "Booker Stock Club #1 Stock of the Day: $TICKER",
  /** Follows the day's change, as in "+45.2% today". */
  today: "today",
  volume: "Volume",
  country: "Country",
  instOwn: "Inst own",
  borrow: "Borrow",
  levels: "Levels above",
  /** Shown in place of a number or fact that is not known. */
  missing: "-",
  /** Last line, after a blank line. */
  explainer:
    "The rule Rob backtested on these alerts: buy after the alert, sell 30 minutes later, with a 10% stop. For education only, not a recommendation to buy or sell anything.",
} as const;
