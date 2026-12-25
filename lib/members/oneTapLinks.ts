// A public file of the Membership and Billing area (scripts/area-walls/areas.json), for the club's Monday
// reminders alone: what it takes to put a member's one-tap sign-in link and one-click unsubscribe link in an
// email. issueWelcomeToken adds a row to member_welcome_tokens through the store supabaseWelcomeStore makes;
// promoUnsubscribeLinks only signs a link. All three still live in lib/members/welcome.ts; their names, arguments
// and results are the promise. The welcome and purchase emails, their retries and the checkout sign-in stay
// behind the wall. Keep this file to those three names.
export { issueWelcomeToken, promoUnsubscribeLinks, supabaseWelcomeStore } from "@/lib/members/welcome";
