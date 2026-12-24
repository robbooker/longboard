# Conversation pins

Pin a room from Chat settings, or an accepted DM from its conversation settings. A labeled Pinned section appears above Your Communities in the sidebar and mobile navigation drawer. Each item has a pin indicator, an open button, and an accessible Unpin button. The single favorite feature remains independent.

Pins are saved for the signed-in chat account on the server, survive reloads and device changes, and retain insertion order regardless of new messages or conversations. Pinning an existing target is idempotent. Unpinning and repinning adds it to the end. Each account can save up to 50 targets.

`GET /api/chat/pins` returns visible pins; `POST` accepts `{action: 'pin' | 'unpin', target: {kind: 'room', room} | {kind: 'dm', conversationId} | {kind: 'page', page: 'gainers-table'}}`. The API verifies chat identity, checks mutation origins, ignores client account IDs and labels, and disables caching. The `chat_pins` service-only SQL function uses the existing `chat_favorite_target` access validator on writes and every read: only entitled rooms and accepted participant DMs with current membership and no block in either direction are returned. Unavailable pins remain saved but hidden; deleted conversations cascade away. Opens revalidate access before navigation. The sidebar also refreshes on focus, visibility, local pin changes, and explicit retry. Account rows are locked for mutations to enforce the cap across concurrent requests. No browser role can read the table or invoke the function.

## Page pin (Gainers Table)

Members with access to the `gainers` room can also pin the Gainers Table sidebar page (`page_slug = 'gainers-table'` on `public.chat_conversation_pins`, added in `20261229120000_chat_pin_gainers_table.sql`). When Gainers Table is open, the desktop Chat settings menu labels its top section "This page" and replaces the room's Pin/Favorite items with "Pin Gainers Table" / "Unpin Gainers Table"; the phone Room info sheet does the same. Clicking the pinned "Gainers Table" entry in the sidebar opens the page through the normal sidebar page path. `public.chat_pins` enforces `public.chat_account_has_room(p_user_id, 'gainers')` on both writes and reads (dropping the pin from the list if access is revoked), and counts page pins toward the same 50-pin cap and insertion order as rooms and DMs. Favorites remain room and DM only. Other sidebar pages keep their existing menu and info-sheet behavior unchanged.

## App pins

Every app with a row in the sidebar's Apps section can be pinned the same way (`PINNABLE_CHAT_PAGES` in `lib/chatFavorite.ts`, built from the one apps registry `lib/chatApps.ts`, so a new app is pinnable with nothing added). With the app open, the desktop Chat settings menu and the phone Room info sheet offer "Pin <app>" / "Unpin <app>". The pin is stored as `page_slug = <app id>`; `20270201120000_chat_pin_app_pages.sql` lets the column hold any slug of the right shape and the server decides the rest. A pin never grants access: `app/api/chat/pins/route.ts` refuses to save a pin for an app the member cannot open (the same `invalid_pin` answer an unknown page gets) and, on every read, leaves out a pinned app the member cannot open right now by the Apps section's own rule (`chatAppsFor`). The row is kept, so the pin is back if access returns. An app that is a site of its own (`site` in the registry, today Tasks) is a new-tab link both as its Apps row and as its pin; the link is the chat's own `/api/chat/app-site/<app>`, which sends a member who has the app on to the site and answers 404 to anyone else (the site's address is only in `lib/chatAppSites.server.ts`). Its card, pane and page show the site in a frame under a slim bar with the same Pin / Unpin control and "Open in new tab", so it is pinned from a card. A pinned app the member cannot open does not count toward the 50-pin limit: every pin tells `chat_pins` which pinned apps are hidden (`p_hidden_pages`).

Checks: `node_modules/.bin/vitest run lib/__tests__/chatPinApps.test.ts`, `node scripts/tests/chat-pin-gainers-table-database.mjs` (check 9), `node scripts/tests/run-browser-tests.mjs chat-pin-apps`.

## Verification

- `node scripts/tests/chat-pin-gainers-table-database.mjs`: isolated PGlite SQL checks for the Gainers Table page pin migration, rollback, legacy check guard, access control/revocation, PostgREST compatibility, and 50-pin cap.

- `node scripts/tests/chat-pins-database.mjs`: isolated PGlite SQL permissions, account isolation, stable ordering, idempotency, cap, unpin, favorite independence, room revocation, DM participation/status/blocks/revocation and deletion.
- `node_modules/.bin/vitest run lib/__tests__/chatPinsRoute.test.ts`: authentication, origin, malformed input, trusted identity, safe label projection, unpin and safe errors.
- `node_modules/.bin/tsc --noEmit --incremental false`
- `node_modules/.bin/eslint app/api/chat/pins/route.ts components/chat/ChatPins.tsx lib/__tests__/chatPinsRoute.test.ts`
- `node scripts/tests/chat-pins-fixture.mjs` runs a synthetic database/protocol server on 54543. Start Next on 3343 with `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54543`, `NEXT_PUBLIC_SUPABASE_ANON_KEY=test-anon-key`, and `SUPABASE_SERVICE_ROLE_KEY=test-service-role`, then run `node scripts/tests/chat-pins-browser.mjs`. This uses actual Chromium, Next handlers and SQL with synthetic accounts only.

Deploy the additive migration through the dedicated release service before exposing the new API. No production data or schema is changed by these tests.

Parent release validation: all 804 unit tests and 71 release-service tests passed, isolated pins SQL suite passed, and production build succeeded. Reviewed desktop and 320px mobile screenshots and the additive migration/access checks. Agent verified actual Chromium pin/unpin, reload, order after new activity, account isolation, revoked access, Gainers and retry after API failure. No physical-phone test was performed.
