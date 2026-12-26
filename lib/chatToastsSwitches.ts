// Pop-up alerts (toasts): what the rest of the chat needs from them, and nothing else. The kinds of
// alert a member can switch on and off (TOAST_KINDS), reading and saving a member's choices, and the
// event the club admin panel fires for an alert it has just posted itself. A public file of the
// Bell and Pop-up Alerts area (docs/chat-area-walls.md). No code of its own: it passes on these
// names from lib/chatToasts.ts, so the rules for which alert pops up when stay private.
export { CLUB_ALERT_OWN_EVENT, TOAST_KINDS, resolveToastPreferences, saveToastPreference, type ToastKind } from "./chatToasts";
