// #662 Trade from a Booker Stock Club alert: the release switch. It decides only who SEES the
// feature (the Trade button, the upgrade line, the status and price route). It is not a trading
// rule: the order route, the desk and who may trade are untouched and have their own gates.
import { isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

/**
 * First release: the chat's owner alone, so he can test real orders on the live site before any
 * member sees the button. To open it to members, set this to false: nothing else changes (the rules
 * for members are already written and tested: button, Connect link or upgrade line).
 */
export const ALERT_TRADE_OWNER_ONLY = true;

/**
 * For automated tests only: lets a local test run exercise the member rules while the switch above
 * is still on. It is read only outside a production build and outside Vercel (which sets VERCEL on
 * every deployment, previews included), so no setting on the live site or a preview can open the
 * feature: there, only the constant counts.
 */
export const ALERT_TRADE_TEST_OPEN_ENV = "ALERT_TRADE_TEST_OPEN_TO_MEMBERS";

export function alertTradeOwnerOnly(env: Record<string, string | undefined> = process.env, ownerOnly: boolean = ALERT_TRADE_OWNER_ONLY): boolean {
  if (!ownerOnly) return false;
  const localTestRun = env.NODE_ENV !== "production" && !env.VERCEL && !env.VERCEL_ENV;
  return !(localTestRun && env[ALERT_TRADE_TEST_OPEN_ENV] === "1");
}

/**
 * Whether the alert-trade feature exists for this sign-in at all.
 *  - Owner only (today): the chat's owner on his own signed-in browser (isChatOwner: never an API
 *    token, never an agent). Everyone else gets nothing: the alert card is as it was.
 *  - Opened (later): everyone, and the existing rules decide what each member sees.
 */
export function canSeeAlertTrade(auth: OwnerCheckAuth, env: Record<string, string | undefined> = process.env, ownerOnly: boolean = alertTradeOwnerOnly(env)): boolean {
  if (!auth?.access) return false;
  if (!ownerOnly) return true;
  return isChatOwner(auth, env);
}
