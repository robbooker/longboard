// A public file of the Membership and Billing area (scripts/area-walls/areas.json): the one question the chat
// screen and the alert-trade route ask about the Inner Circle upgrade. Would the upgrade page offer it to this
// member (canSeeUpgradeRow, a read), and where is that page (UPGRADE_PATH)? Both still live in
// lib/members/upgrade.ts; their names, arguments and results are the promise. The payment links, the purchase
// reference and the member-record lookup stay behind the wall. Keep this file to those two names.
export { UPGRADE_PATH, canSeeUpgradeRow } from "@/lib/members/upgrade";
