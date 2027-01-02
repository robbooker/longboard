// Which fixture and settings each chat browser test needs. Read by run-browser-tests.mjs. (chat-posting-links-quad- and chat-quad-advance-browser.mjs are
// checks that chat-skip-latest imports with --posting-links / --quad-advance; see its variants.)
//
// Every entry is a scripts/tests/<name>-browser.mjs file. Defaults, when a field is left out:
//   fixture  <name>-fixture.mjs when it exists, otherwise 'shared' (chat-mobile-fixture.mjs on the
//            test's own ports). 'none' runs the test on its own (it builds its own page).
//   app      the first localhost:3xxx port in the test; the Next dev server listens there.
//   db       the first 127.0.0.1:5xxxx port in the test, otherwise app + 51200; the fixture's port.
//   preload  <name>-preload.mjs when it exists (loaded into the Next server with --import).
//   env      preset names from PRESETS, added to the Next server's environment.
//   portEnv  pass CHAT_FIXTURE_PORT/CHAT_APP_PORT to the fixture (default: when the test names its db port).
//   weight   seconds on CI, used to balance shards until browser-weights.json has a measured time for the test
//            (update-browser-weights.mjs writes that file); with neither, the median test.
//   timeout  seconds before the test is stopped (default 240).
//   area     metadata only: which chat area the test belongs to: an area id from scripts/area-walls/areas.json
//            ('gainers', 'studio', 'push' and so on) or 'desk'; see docs/chat-area-walls.md. A test checks every tag
//            names a real area. `npm run test:area -- <area>` lists them. It changes nothing about what runs.
//   variant/args  run the same test file again with these arguments, reported as <name>:<variant>.
//   sharedEnv     extra environment for both the fixture and the test.
//   clock    'HH:MM': the fixture, the Next server, the test and every page it opens start at the next
//            weekday's HH:MM in New York, whatever time the run really is (#499, test-clock.mjs). The
//            clock still ticks. #525: every test that reads "today" in New York has one (9:00 AM, so
//            alerts seeded minutes or hours back are still today), and it works beside a preload.
//   only     'main': the test is too slow for every pull request, so it runs only on a push (to main) and on a
//            run started by hand (GITHUB_EVENT_NAME is push or workflow_dispatch), where it counts like any
//            other test. On a pull request, and in a local run of everything, it is left out of the plan and
//            the shards; naming it on the command line always runs it. `--list --event pull_request` (or
//            push) prints the plan for that event. Any other value stops the run. (#666)
//   coveredBy  required with only: 'main', and only there: the full names (<name>:<variant>) of the entries
//            that make the same checks on every pull request. Each must be in this file, not retired and not
//            itself `only`, or the run stops: a main-only test never becomes the one place a check is made
//            by accident. (browser-plan.mjs; lib/__tests__/browserTestPlan.test.ts)
// quarantine: '<reason>' runs the test and reports it, but a failure does not fail the check.
// retired:    '<reason>' the test is not run.
// Every value here is synthetic; no production key ever belongs in this file.

export const PRESETS = {
  journal: { OPENAI_API_KEY: 'fixture', ANTHROPIC_API_KEY: 'fixture', POLYGON_API_KEY: 'fixture' },
  // Booker Bot: switched on for every member, with a made-up key; chat-helper-preload.mjs answers api.anthropic.com.
  helper: { CHAT_HELPER: 'on', CHAT_HELPER_AUDIENCE: 'members', ANTHROPIC_API_KEY: 'synthetic-anthropic-key-never-a-production-secret' },
  attachments: {
    TRANSLOADIT_KEY: 'test-key', TRANSLOADIT_SECRET: 'test-secret', CHAT_TEST_SCANNER: 'isolated-fixture',
    NEXT_PUBLIC_GIPHY_API_KEY: 'test-key', require: './scripts/tests/chat-attachments-scanner-fixture.cjs',
  },
  voice: {
    TRANSLOADIT_KEY: 'test-key', TRANSLOADIT_SECRET: 'test-secret', CHAT_TEST_SCANNER: 'isolated-fixture',
    OPENAI_API_KEY: 'test-key', require: './scripts/tests/chat-voice-provider-fixture.cjs',
  },
  scanner: { TRANSLOADIT_KEY: 'test-key', TRANSLOADIT_SECRET: 'test-secret', CHAT_TEST_SCANNER: 'isolated-fixture' },
  openai: { OPENAI_API_KEY: 'test-key' },
  // #663: the sidebar as members get it (groups start folded); every other test starts with them open.
  sidebarFolded: { NEXT_PUBLIC_CHAT_SIDEBAR_START: 'folded' },
  tourLaunch: { CHAT_TOUR_FIXTURE_DAY: '2024-01-01' },
  // The design vote closes on Jan 8, 2027 and its video on Jan 2: this keeps the vote's test running after both.
  designVoteInDate: { DESIGN_VOTE_TEST_FLAGS: 'in-date' },
  // Goal Grid Tips: a made-up key so Tips are on; chat-goal-grid-preload.mjs answers generativelanguage.googleapis.com.
  goalGridTips: { GEMINI_API_KEY: 'synthetic-gemini-key-never-a-production-secret' },
  cron: { CRON_SECRET: 'synthetic-local-cron' },
  // The typing test answers the page's Ably socket itself; no real Ably is reached.
  ably: { CHAT_ABLY_API_KEY: 'fake.key:secret', CHAT_ABLY_ROLLOUT: 'all' },
  // EVENT-STREAM step 1: numbered room events and the catch-up endpoint.
  eventStream: { CHAT_EVENT_STREAM: 'all' },
  // D-212: the closed bell reads its numbers from chat_activity_counters.
  bellCounters: { CHAT_BELL_COUNTERS: 'all' },
  membership: { CHAT_MEMBERSHIP_EXPORT_KEY: 'synthetic-test-key-never-a-production-secret' },
  // #338: the tokens Marketing HQ uses for the FAQ suggestions feed and review (synthetic).
  // #340: the token the nightly gainers job uses (synthetic).
  gainersDaily: { CHAT_GAINERS_DAILY_TOKEN: 'synthetic-gainers-daily-token-never-a-production-secret' },
  // #341: the Runner Risk Watch sender's secret (synthetic).
  runnerWatch: { CHAT_RUNNER_WATCH_TOKEN: 'synthetic-runner-watch-token-never-a-production-secret' },
  // #371: the token the Gainers Table lookup program uses (synthetic).
  gainersLookup: { CHAT_GAINERS_LOOKUP_TOKEN: 'synthetic-gainers-lookup-token-never-a-production-secret' },
  // #372: a key for the Gainers Table's snapshot; chat-gainers-table-preload.mjs answers Polygon (synthetic).
  polygon: { POLYGON_API_KEY: 'synthetic-polygon-key-never-a-production-secret' },
  // #458: a key for Short Check's overseas feed; chat-gainers-nexus-preload.mjs answers it (synthetic).
  shortCheck: { SHORT_CHECK_API_KEY: 'synthetic-short-check-key-never-a-production-secret' },
  faqReview: { CHAT_FAQ_SUGGESTIONS_READ_TOKEN: 'synthetic-faq-read-token-never-a-production-secret', CHAT_FAQ_SUGGESTIONS_WRITE_TOKEN: 'synthetic-faq-write-token-never-a-production-secret' },
  // #302: the What's New poster's shared secret (synthetic).
  whatsNew: { WHATS_NEW_TOKEN: 'synthetic-whats-new-token-never-a-production-secret' },
  // #384: Stripe's webhook secret and a test key; chat-members-join-preload.mjs answers Stripe and Resend (synthetic).
  oneSignIn: { CHAT_ONE_SIGNIN: "on" },
  members: {
    STRIPE_WEBHOOK_SECRET: 'whsec_synthetic_members_test_secret_never_real', STRIPE_SECRET_KEY: 'sk_test_synthetic_never_a_real_key',
    RESEND_API_KEY: 're_synthetic_never_a_real_key', MEMBERS_FROM_EMAIL: 'Booker Stock Club <club@example.test>',
  },
  // #640: the Booker Stock Club member access reminders switched on (chat-members-welcome's last step).
  accessReminders: { MEMBER_ACCESS_REMINDERS: 'on' },
  // #502: made-up LiveKit settings; LIVEKIT_URL is chat-stage-video-browser.mjs's own stand-in on this machine.
  livekit: { LIVEKIT_URL: 'ws://127.0.0.1:54633', LIVEKIT_API_KEY: 'APIsyntheticNeverReal', LIVEKIT_API_SECRET: 'synthetic-livekit-secret-never-a-production-secret' },
  // #509: the same made-up LiveKit settings, pointed at chat-stage-phone-browser.mjs's own stand-in.
  livekitPhone: { LIVEKIT_URL: 'ws://127.0.0.1:54643', LIVEKIT_API_KEY: 'APIsyntheticNeverReal', LIVEKIT_API_SECRET: 'synthetic-livekit-secret-never-a-production-secret' },
  // #570: made-up LiveKit settings pointed at chat-stage-attendees-browser.mjs's own stand-in.
  livekitAttendees: { LIVEKIT_URL: 'ws://127.0.0.1:54870', LIVEKIT_API_KEY: 'APIsyntheticNeverReal', LIVEKIT_API_SECRET: 'synthetic-livekit-secret-never-a-production-secret' },
  // #573: made-up LiveKit settings pointed at chat-host-panel-browser.mjs's own stand-in.
  livekitHostPanel: { LIVEKIT_URL: 'ws://127.0.0.1:54873', LIVEKIT_API_KEY: 'APIsyntheticNeverReal', LIVEKIT_API_SECRET: 'synthetic-livekit-secret-never-a-production-secret' },
  // #386: the Booker Stock Club cron runs at any hour in the test (ignored in a production build).
  stockClub: { STOCK_CLUB_ANY_HOUR: '1' },
  solAlerts: {
    CHAT_SOL_WEBHOOK_SECRET: 'whsec_' + Buffer.from('synthetic-sol-example-only').toString('base64'),
    CHAT_SOL_INBOX_ADDRESS: 'inbox@example.test',
    CHAT_SOL_SENDER: 'sender@example.test',
    CHAT_SOL_REQUIRE_DMARC: '0',
    RESEND_API_KEY: '',
  },
  // #567: The Options Guy Alerts synthetic ingest settings.
  optionsAlerts: {
    CHAT_OPTIONS_INGEST_TOKEN: 'synthetic-options-ingest-token-never-a-production-secret',
    CHAT_OPTIONS_TELEGRAM_CHANNEL_ID: '-1003249968485',
    CHAT_OPTIONS_START_AT: '2026-11-01T00:00:00Z',
  },
  // Rob 12-15 and 12-21: the Trading Desk for Longboard, SS Mastermind, BSC Inner Circle and IC
  // Short Sellers members (default without it: the owner and admins). Add it
  // to a test's env to run its Next server that way; the app lists that test asserts then gain
  // 'trading-desk' for members. (chat-trading-desk sets it itself for its members case.)
  tradingDeskMembers: { TRADING_DESK_AUDIENCE: 'members' },
  // #662: runs the alert-trade member rules while the release switch (ALERT_TRADE_OWNER_ONLY) is still on.
  // Read only by a local test server: a production build or anything on Vercel ignores it (lib/tradingDeskAlertAccess.ts).
  alertTradeMembers: { ALERT_TRADE_TEST_OPEN_TO_MEMBERS: '1' },
  // #662: the address of the fake TradeZero order server that chat-club-trade runs itself (a made-up key;
  // nothing real is at that port and no real relay or TradeZero address is ever used).
  tradeZeroFake: { TRADEZERO_RELAY_URL: 'http://127.0.0.1:54866', TRADEZERO_RELAY_SHARED_KEY: 'synthetic-relay-key-never-a-production-secret' },
  // NEON-589: Alice's synthetic fixture account id as the configured chat owner for chat-desk-strip.
  deskStripOwner: {
    CHAT_OWNER_ACCOUNT_ID: '00000000-0000-4000-8000-000000000001',
  },
  // Go live list: Alice is the chat owner and the Longboard room's members can watch the Studio,
  // so the Longboard row opens the Studio host page while every other row keeps the usual link.
  goLiveStudio: {
    CHAT_OWNER_ACCOUNT_ID: '00000000-0000-4000-8000-000000000001',
    CHAT_STUDIO_MEMBER_ROOMS: 'main',
  },
  // Bring Your Own AI: open to members in tests.
  bringAiMembers: { BRING_AI_AUDIENCE: 'members' },
};

export const TESTS = [
  { name: 'chat-action-menu-dismiss', fixture: 'none' },
  { name: 'chat-activity-trace', retired: 'Needs a hand-made app/trace-test page that must never be committed (docs/chat-activity-trace.md); nothing to run it against.' },
  { name: 'chat-announcement-likes' },
  { name: 'chat-announcements' },
  { name: 'chat-api-tokens', fixture: 'none' },
  { name: 'chat-approvals-top' },
  { name: 'chat-archive-controls' },
  { name: 'chat-archive-order' },
  { name: 'chat-attachment-only', fixture: 'chat-shortscout-authorization-fixture.mjs', env: ['attachments'] },
  { name: 'chat-attachments', env: ['attachments'] },
  { name: 'chat-attachments-shortscout', app: 3204, env: ['attachments'] },
  { name: 'chat-auto-scroll' },
  { name: 'chat-avatars' },
  { name: 'chat-boardroom-access' },
  { name: 'chat-bootstrap', retired: 'A benchmark comparing two production builds (before/after), not a pass/fail check of one build.' },
  // Clarity ("Make clearer" in the Liz and Rob DM): the + menu rows, the review panel, both sends, My original.
  { name: 'chat-clarity', area: 'clarity', fixture: 'none' },
  { name: 'chat-clipboard', fixture: 'none' },
  // #457: chat admins post in Booker Stock Club; members stay read-only.
  { name: 'chat-club-admin-posts', area: 'club', timeout: 300 },
  { name: 'chat-ai-insights', area: 'insights', timeout: 300 },
  { name: 'chat-delete-replies' },
  { name: 'chat-device-store' },
  { name: 'chat-dm-alignment', area: 'dms', env: ['attachments'] },
  { name: 'chat-dm-copy', area: 'dms' },
  { name: 'chat-dm-directory', area: 'dms' },
  { name: 'chat-dm-header', area: 'dms' },
  { name: 'chat-dm-media', area: 'dms', env: ['attachments'] },
  { name: 'chat-dm-html', area: 'dms', env: ['attachments'] },
  // Live DMs over a faked Ably; its preload sends the server's publishes to the test's hub and lets the test flip CHAT_DM_LIVE.
  { name: 'chat-dm-live', area: 'dms', env: ['ably'], timeout: 600, weight: 300 },
  { name: 'chat-dm-message-actions', area: 'dms' },
  { name: 'chat-dm-open-reads', area: 'dms' },
  { name: 'chat-dm-previews', area: 'dms' },
  { name: 'chat-dm-send-focus', area: 'dms' },
  { name: 'chat-dm-sidebar', area: 'dms' },
  { name: 'chat-alert-sounds', area: 'bell', fixture: 'none' },
  { name: 'chat-dm-sound', area: 'dms' },
  { name: 'chat-dm-spacing', area: 'dms' },
  { name: 'chat-early-typing' },
  { name: 'chat-edit-approved' },
  { name: 'chat-enter-replies' },
  { name: 'chat-event-stream', env: ['ably', 'eventStream'], timeout: 420 },
  // About 270-360s of test on CI (its quiet windows are 6s there and it switches rooms ~25 times,
  // and it waits out the five-minute stream confirm): a 300s budget left slow runners short (#359).
  // #666: two parts of one file (--part), each on its own fixture and sign-in (it was one run of 7 to 9
  // minutes, and waited up to 90 s for the five-minute stream confirm on the way). The run as it was, one
  // page kept open through every check and across that confirm, stays as `long`, on main only.
  { name: 'chat-stream-switch-reads', variant: 'counts', args: ['--part=counts'], preload: 'chat-event-stream-preload.mjs', env: ['ably', 'eventStream'], timeout: 720, weight: 300 },
  { name: 'chat-stream-switch-reads', variant: 'gaps', args: ['--part=gaps'], preload: 'chat-event-stream-preload.mjs', env: ['ably', 'eventStream'], timeout: 720, weight: 250 },
  { name: 'chat-stream-switch-reads', variant: 'long', args: ['--part=long'], preload: 'chat-event-stream-preload.mjs', env: ['ably', 'eventStream'], timeout: 720, weight: 500, only: 'main',
    coveredBy: ['chat-stream-switch-reads:counts', 'chat-stream-switch-reads:gaps'] },
  { name: 'chat-favorite' },
  { name: 'chat-feature-archive', retired: 'An older copy of the first half of chat-archive-controls, which runs the same archive flow plus paging and search.' },
  { name: 'chat-feature-card-layout', area: 'features' },
  { name: 'chat-feature-colors', area: 'features' },
  { name: 'chat-features-link', area: 'features' },
  { name: 'chat-pages' },
  // #529 Booker Tube: chat-video-picks-preload.mjs answers YouTube's feeds; the daily job runs with the synthetic cron secret.
  { name: 'chat-video-picks', area: 'tv', env: ['cron'], timeout: 480 },
  // #441: the address bar follows the page on screen (?page=<name>), with Back between pages and rooms.
  { name: 'chat-page-urls', area: 'news', timeout: 360 },
  { name: 'chat-page-link-saves' },
  { name: 'chat-page-link-poster' },
  { name: 'chat-page-link-saves-unapplied', sharedEnv: { CHAT_FIXTURE_DEFER_MIGRATIONS: '20261030230000_chat_page_link_saves_reactions.sql,20261031090000_chat_private_link_poster.sql,20261214120000_chat_clap_congrats_reactions.sql' } },
  { name: 'chat-faq', env: ['openai', 'faqReview'] },
  { name: 'chat-faq-collapse' },
  { name: 'chat-improvement-suggestions' },
  { name: 'chat-feature-notice-banner', area: 'features' },
  { name: 'chat-feature-priority', area: 'features' },
  { name: 'chat-feature-priority-notice', area: 'features' },
  { name: 'chat-gainers', area: 'gainers', fixture: 'none' },
  // #419: every Gainers alert shows its own small time and date; other rooms keep their grouping.
  { name: 'chat-gainers-alert-time', area: 'gainers', clock: '09:00' },
  // #436: the latest press release under a stock's first alert, posted through the lookup route.
  // #499: at 9:00 AM New York on a weekday, so its alerts always fall in today's Eastern day.
  { name: 'chat-gainers-alert-news', area: 'gainers', env: ['gainersLookup'], clock: '09:00' },
  { name: 'chat-one-signin', area: 'billing', fixture: 'chat-search-jump-fixture.mjs', env: ['members', 'oneSignIn'], sharedEnv: { CHAT_FIXTURE_ONE_SIGNIN: 'on' }, timeout: 360 },
  { name: 'chat-members-join', area: 'billing', env: ['members'], timeout: 360 },
  // #545: Rockwell Team email-code door; reuses the members preload (fake Resend, no email sent).
  { name: 'chat-rockwell-door', area: 'billing', preload: 'chat-members-join-preload.mjs', env: ['members'], timeout: 360 },
  // #549: Public Webinar room and open name-and-email door (/join/webinar); fake Resend, no email sent.
  // #568: chat opens while a webinar is live, so the test runs a stand-in LiveKit for its live-posting checks.
  { name: 'chat-public-webinar', preload: 'chat-members-join-preload.mjs', env: ['members', 'livekit'], timeout: 360 },
  // #550: IC Short Sellers rooms (ic-chat, ic-webinar, ic-announcements, short-selling-news) and closed door (/join/ic); fake Resend, no email sent.
  { name: 'chat-ic-rooms', preload: 'chat-members-join-preload.mjs', env: ['members'], timeout: 360 },
  // #597: IC-only members also get Gainers (room, Table, Balloons) and the Reader; fake Polygon (chat-gainer-balloons-preload.mjs).
  { name: 'chat-ic-gainers-reader', area: ['gainers', 'reader'], preload: 'chat-gainer-balloons-preload.mjs', env: ['gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #390: the welcome email and one-tap sign-in; the same fake Stripe and Resend as chat-members-join.
  // #640: 10 AM Eastern so the access reminders' cron is outside its 9 PM to 8 AM quiet hours.
  { name: 'chat-members-welcome', area: 'billing', preload: 'chat-members-join-preload.mjs', env: ['members', 'cron', 'accessReminders'], timeout: 360, clock: '10:00' },
  { name: 'chat-pairs', area: 'pairs', env: ['polygon'] },
  { name: 'chat-gainers-table', area: 'gainers', env: ['gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #476: the heading as one slim "About this table" bar; reuses the Gainers Table's fake Polygon.
  // #528: Gainer Balloons (the app and the Dual, Quad and Six card), with a fake Polygon (chat-gainer-balloons-preload.mjs).
  // Parts of one file (--part), each with its own fixture, so no one run is long on a slow runner.
  // #666: the app on a computer is six parts (it was one, and at 10 to 20 minutes it set the whole check's time).
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-place', args: ['--part=app-place'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-local', args: ['--part=app-local'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-details', args: ['--part=app-details'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-skies', args: ['--part=app-skies'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-storms', args: ['--part=app-storms'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-night', args: ['--part=app-night'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  // The same six on one page kept for the whole run, as they were before #666 (10 to 20 minutes): main only.
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'app-long', args: ['--part=app-long'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00', only: 'main',
    coveredBy: ['app-place', 'app-local', 'app-details', 'app-skies', 'app-storms', 'app-night'].map(part => `chat-gainer-balloons:${part}`) },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'cards', args: ['--part=cards'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainer-balloons', area: 'gainers', variant: 'small', args: ['--part=small'], env: ['gainersLookup', 'polygon'], timeout: 1500, clock: '09:00' },
  { name: 'chat-gainers-heading', area: 'gainers', preload: 'chat-gainers-table-preload.mjs', env: ['gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #458: the overseas marker beside a "US" block, from a fake Short Check (chat-gainers-nexus-preload.mjs).
  { name: 'chat-gainers-nexus', area: 'gainers', env: ['gainersLookup', 'polygon', 'shortCheck'], timeout: 300, clock: '09:00' },
  // #386: Booker Stock Club; chat-stock-club-preload.mjs answers Polygon (synthetic).
  { name: 'chat-stock-club', area: 'club', env: ['cron', 'gainersLookup', 'polygon', 'stockClub'], timeout: 360, clock: '09:00' },
  { name: 'chat-club-postcards', area: 'club', fixture: 'chat-club-monday-reminders-fixture.mjs', preload: 'chat-stock-club-preload.mjs', timeout: 300, clock: '09:00' },
  { name: 'chat-short-seller-postcards', fixture: 'chat-club-monday-reminders-fixture.mjs', timeout: 300, clock: '10:15' },
  // #378: the Terminal theme on a room, the Gainers Table and the FAQ; reuses the Gainers Table's fake Polygon.
  { name: 'chat-terminal-theme', preload: 'chat-gainers-table-preload.mjs', env: ['gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #501: stage mode (admin-only preview); its stock panel reads the Gainers Table through the same fake Polygon.
  { name: 'chat-stage-mode', area: 'studio', preload: 'chat-gainers-table-preload.mjs', env: ['gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #502: live video in stage mode, open to members; LiveKit is a stand-in inside the test, and the stock panel reads the Gainers Table through the same fake Polygon.
  // #509: the phone's viewing room for a live room (video, and the room chat on a button); LiveKit is a stand-in inside the test.
  { name: 'chat-stage-phone', area: 'studio', env: ['livekitPhone'], timeout: 780, weight: 210 },
  // #522: longer since the test also waits out the half minute before the server closes an ended room, twice.
  // #666: two parts of one file (--part), each on its own fixture: `seats` is the last block ("two seats"),
  // `main` everything before it. The one run it was (about 8 minutes, most of it the product's own waits)
  // stays as `long`, on main only: there "two seats" follows two earlier broadcasts and a key reset.
  { name: 'chat-stage-video', area: 'studio', variant: 'main', args: ['--part=main'], preload: 'chat-gainers-table-preload.mjs', env: ['livekit', 'gainersLookup', 'polygon'], timeout: 900, clock: '09:00', weight: 400 },
  { name: 'chat-stage-video', area: 'studio', variant: 'seats', args: ['--part=seats'], preload: 'chat-gainers-table-preload.mjs', env: ['livekit', 'gainersLookup', 'polygon'], timeout: 900, clock: '09:00', weight: 140 },
  { name: 'chat-stage-video', area: 'studio', variant: 'long', args: ['--part=long'], preload: 'chat-gainers-table-preload.mjs', env: ['livekit', 'gainersLookup', 'polygon'], timeout: 900, clock: '09:00', weight: 470, only: 'main',
    coveredBy: ['chat-stage-video:main', 'chat-stage-video:seats'] },
  // #507: the host sets the stock on screen for everyone; LiveKit, Ably and Polygon are all stand-ins (its own preload has the last two).
  { name: 'chat-stage-on-screen', area: 'studio', env: ['ably', 'livekit', 'gainersLookup', 'polygon'], timeout: 360, clock: '09:00' },
  // #508: Raise hand for everyone watching; LiveKit (the room's participants and their attributes) is a stand-in inside the test.
  { name: 'chat-stage-hand', area: 'studio', preload: 'chat-gainers-table-preload.mjs', env: ['livekit', 'gainersLookup', 'polygon'], timeout: 360 },
  // #524: webinar notices (Booker Stock Club, the recording on the ended notice); LiveKit is a stand-in inside the test.
  { name: 'chat-stage-notice', area: 'studio', env: ['livekit'], timeout: 420, weight: 150 },
  // #562: members chat in Booker Stock Club while a webinar is live there (its own stand-in LiveKit, as above).
  { name: 'chat-club-live-chat', area: 'club', env: ['livekit'], timeout: 300 },
  // #537: the Webinars room, its notice in every room and its recordings room; LiveKit and Ably are stand-ins inside the test.
  // It waits out the real 20 seconds after a broadcast stops, once.
  { name: 'chat-webinars-room', env: ['ably', 'livekit'], timeout: 600, weight: 200 },
  // #563: admin-only "Go live" webinar list at the top of the sidebar; LiveKit is a stand-in inside the test.
  { name: 'chat-go-live-list', env: ['livekit', 'goLiveStudio', 'sidebarFolded'], timeout: 360, clock: '09:00' },
  // #541: the Rockwell Team rooms (webinar with open chat, announcements with recordings), their own sidebar heading,
  // and the notice in those two rooms only; LiveKit and Ably are stand-ins inside the test. It waits out the real 20 seconds once.
  { name: 'chat-rockwell-rooms', env: ['ably', 'livekit'], timeout: 600, weight: 200 },
  { name: 'chat-header-cards' },
  // Booker Bot (the "?" helper): on for members; chat-helper-preload.mjs answers the model and records the request (synthetic key).
  { name: 'chat-helper', area: 'helper', env: ['helper'] },
  { name: 'chat-find-box', area: 'helper', env: ['helper', 'sidebarFolded'], preload: 'chat-helper-preload.mjs', timeout: 360 },
  { name: 'chat-tour', area: 'tour', env: ['helper', 'sidebarFolded', 'tourLaunch'], preload: 'chat-helper-preload.mjs', timeout: 360 },
  // Booker Bot in the Six, Quad and Dual views: the "?" in their toolbar, the same panel and stand-in model, and actions that name the card.
  { name: 'chat-helper-multiview', area: 'helper', env: ['helper'], preload: 'chat-helper-preload.mjs', timeout: 360 },
  // Text size: Profile settings, Booker Bot (the same stand-in model), a reload, Six view and a phone.
  { name: 'chat-text-size', env: ['helper'], preload: 'chat-helper-preload.mjs', timeout: 360 },
  { name: 'chat-jammie-admin' },
  { name: 'chat-jammie-approval' },
  { name: 'chat-jumping' },
  // #477: Latest grays out while the newest message is on screen (rooms, DMs, threads, phone, themes).
  { name: 'chat-latest-grayed', fixture: 'none' },
  { name: 'chat-list-anchor' },
  // #473: Earlier/Newer messages leave the reader's message where it is (room, DM, thread; phone and computer).
  // #520: Latest stays usable after another request takes over from it; Show sent message retries by itself.
  { name: 'chat-latest-stuck' },
  { name: 'chat-load-keeps-place', timeout: 360 },
  { name: 'chat-membership-alignment' },
  { name: 'chat-membership-badges', fixture: 'none' },
  { name: 'chat-membership-records', fixture: 'chat-membership-alignment-fixture.mjs', preload: false, env: ['membership'],
    testNodeOptions: '--import ./scripts/tests/chat-membership-export-preload.mjs' },
  { name: 'chat-menu-settle' },
  // #444: one chat profile per person (the test seeds a linked pair and merges it).
  { name: 'chat-merge-linked-profiles' },
  { name: 'chat-message-reactions' },
  { name: 'chat-message-reactions-voice', fixture: 'chat-message-reactions-fixture.mjs', env: ['voice'] },
  { name: 'chat-mobile' },
  { name: 'chat-mobile-header' },
  { name: 'chat-mobile-keyboard' },
  { name: 'chat-mobile-keyboard-observer', fixture: 'none' },
  { name: 'chat-mobile-reaction-details', fixture: 'none' },
  { name: 'chat-mobile-send', fixture: 'none' },
  // #438: several chats popped out at once, each in its own titled window.
  { name: 'chat-multiple-popouts', timeout: 360 },
  // #542: the admins' chat-only window (one room's chat by itself); LiveKit is a stand-in inside the test (the LIVE mark).
  { name: 'chat-admin-popout', env: ['livekit'], timeout: 480, weight: 150 },
  { name: 'chat-name-apostrophes' },
  { name: 'chat-nav-width' },
  { name: 'chat-nested-reply-counts' },
  // #383: bundles the page itself, so it needs no app server; nothing here reaches a news source.
  { name: 'chat-news-feed', area: 'news', fixture: 'none', timeout: 240 },
  { name: 'chat-notification-formatting', area: 'bell', fixture: 'none' },
  { name: 'chat-notification-formatting-live', area: 'bell', fixture: 'chat-notification-formatting-fixture.mjs', db: 54553, portEnv: true },
  { name: 'chat-notification-list', area: 'bell' },
  { name: 'chat-notification-list-hook', area: 'bell', fixture: 'none' },
  { name: 'chat-notification-filters', area: 'bell', fixture: 'none' },
  { name: 'chat-notification-order', area: 'bell', fixture: 'none' },
  { name: 'chat-notification-unread-first', area: 'bell', fixture: 'none' },
  { name: 'chat-notification-order-live', area: 'bell', fixture: 'chat-social-label-fixture.mjs', preload: 'chat-social-label-preload.mjs' },
  { name: 'chat-notification-order-live', area: 'bell', variant: 'bell-counters', fixture: 'chat-social-label-fixture.mjs', preload: 'chat-social-label-preload.mjs', env: ['bellCounters'], sharedEnv: { CHAT_BELL_COUNTERS_EXPECTED: '1' } },
  { name: 'chat-offline-outbox' },
  // A message that could not be sent is never lost: signed out, refused, paused, lost answers (two sign-ins and several reloads).
  { name: 'chat-outbox-keep', timeout: 600 },
  { name: 'chat-phone-nav', env: ['sidebarFolded'] },
  { name: 'chat-phone-landing' },
  // The phone's room list is the phone's list from its first drawing: no row moves when the page's script
  // arrives (processor slowed six times), a computer's sidebar is as before. The sidebar as members get it.
  { name: 'chat-phone-list-steady', env: ['sidebarFolded'] },
  { name: 'chat-phone-notifications', area: 'push', fixture: 'none' },
  { name: 'chat-phone-notify-prompt', area: 'push' },
  // #414: the larger picture view; it uses the profile-picture fixture (uploads, the public bucket).
  { name: 'chat-picture-view', fixture: 'chat-avatars-fixture.mjs' },
  { name: 'chat-pinned-message-jump' },
  { name: 'chat-pinned-unread', env: ['sidebarFolded'] },
  { name: 'chat-sidebar-fold' },
  // #663: groups start folded (a saved choice wins), the current row is marked, each person orders the sections.
  { name: 'chat-sidebar-arrange', env: ['sidebarFolded'] },
  // #601: clicking an unread room, folded section header, or DM keeps the sidebar's scroll position.
  { name: 'chat-sidebar-scroll-keep' },
  { name: 'chat-column-resize' },
  { name: 'chat-photo-next', env: ['attachments'], timeout: 300 },
  { name: 'chat-pins' },
  { name: 'chat-polls', area: 'polls', env: ['ably'] },
  { name: 'chat-posting-links', fixture: 'none' },
  { name: 'chat-profile-owner', fixture: 'none' },
  { name: 'chat-push-settings', area: 'push', fixture: 'none' },
  { name: 'chat-quad', fixture: 'none' },
  // #492/#493: Dual view (two panes) on a desktop, an open and a closed folding phone.
  { name: 'chat-dual', fixture: 'none' },
  { name: 'chat-six', fixture: 'none' },
  // Card stacks: each Dual and Quad pane and each Six spot holds a stack of cards (swipe, arrows, dots, keys), the new card
  // box, the same room on two panes, removal, old saved layouts, the cap of eight, and what a stack of unseen cards costs (nothing).
  { name: 'chat-card-stacks', fixture: 'none', timeout: 360 },
  // #470/#474: drag the edge beside a Six card to resize that card only (the other row stays); double-click puts it back; saved per account, Reset widths, phone unchanged.
  { name: 'chat-six-widths', fixture: 'none' },
  // #506: a Dual, Quad or Six view card that is just a room's live video; LiveKit is a stand-in inside the test.
  { name: 'chat-video-card', fixture: 'none' },
  // The same card during a Studio broadcast, for a member: its own stand-in for the Studio's LiveKit connection.
  { name: 'chat-studio-card', area: 'studio', fixture: 'none' },
  // #407: the theme control and Terminal in Quad and Six (cards, headers, DMs).
  // Its messages are 10, 20 and 30 minutes old: just after midnight a date line would sit between them.
  { name: 'chat-multiview-theme', fixture: 'none', clock: '12:00' },
  { name: 'chat-left-menu', area: 'looks', fixture: 'none', timeout: 360 },
  { name: 'chat-juniper-layout', area: 'juniper', fixture: 'none' },
  // #660: the Unread DMs button and the Direct messages card in Quad, Six and on a phone.
  { name: 'chat-multiview-dms', area: 'dms', fixture: 'none' },
  // #420: themes and colour combinations in Profile settings (its own fixture: chat-look-fixture.mjs).
  { name: 'chat-look', timeout: 360 },
  // #434: the ShortScout rooms follow the theme and colour combination (its own fixture: chat-ss-theme-fixture.mjs).
  { name: 'chat-ss-theme', timeout: 360 },
  { name: 'chat-quad-pin-collapse' },
  { name: 'chat-quick-switch' },
  // #415 Trader Radio: the Gainers control, the listening states, a squawk playing, the Quad marker (made-up routes and clip).
  { name: 'chat-radio', area: 'radio', fixture: 'none' },
  { name: 'chat-reaction-footer', retired: 'Checks the palm/lemon reaction footer (#259), which the message reaction picker replaced; the picker is covered by chat-message-reactions, chat-announcement-likes and chat-mobile-reaction-details.' },
  { name: 'chat-reaction-timeout', fixture: 'none' },
  { name: 'chat-reactions-review', fixture: 'none' },
  { name: 'chat-recordings' },
  // #513: click-to-play YouTube/Loom (#540: and StreamYard) cards in the recordings rooms (video hosts are intercepted, never reached).
  { name: 'chat-recordings-player', fixture: 'chat-recordings-fixture.mjs', portEnv: true },
  { name: 'chat-refresh', fixture: 'none' },
  { name: 'chat-reply-counts-hook', fixture: 'none' },
  { name: 'chat-reply-notifications', area: 'bell' },
  { name: 'chat-toasts', area: 'bell' },
  { name: 'chat-big-news', area: 'bell', timeout: 360 },
  // #668: the red Go Live alert at the top of the chat (access, stacking, each X, click, end, Quad view). Broadcasts are
  // opened with the database's own functions; no LiveKit.
  { name: 'chat-go-live-alerts', timeout: 300 },
  // #669: the count on the browser tab's title and the red dot on its icon (a DM, a personal tag, a Go Live alert; each
  // one read or closed; Quad view), and in a hidden tab from its own slow numbers-only read. Same fixture and broadcast functions as chat-go-live-alerts.
  { name: 'chat-tab-count', timeout: 300 },
  // With the bell's numbers from the counters (as in production): only then is a hidden tab's read answered. The plain run
  // checks the other side: without the counters that read is refused (503) and the count waits until the tab is shown.
  { name: 'chat-tab-count', variant: 'bell-counters', env: ['bellCounters'], sharedEnv: { CHAT_BELL_COUNTERS_EXPECTED: '1' }, timeout: 300 },
  { name: 'chat-reply-on-replies' },
  // Its three-message runs are written 10 to 12 minutes back and must fall on one day: started just
  // after midnight (00:00 to about 00:30 UTC on CI) the day line split the run and the test failed.
  { name: 'chat-grouped-actions', clock: '12:00' },
  { name: 'chat-text-style', area: 'dms', fixture: 'chat-search-jump-fixture.mjs', portEnv: true, clock: '12:00', timeout: 300 },
  { name: 'chat-reply-path' },
  { name: 'chat-return-message', fixture: 'chat-recordings-fixture.mjs', portEnv: true },
  { name: 'chat-rob-reaction', fixture: 'none' },
  { name: 'chat-room-members-no-count', fixture: 'none' },
  { name: 'chat-room-members-sort', fixture: 'none' },
  { name: 'chat-room-message-pins' },
  { name: 'chat-room-message-pins-hook', fixture: 'none' },
  { name: 'chat-room-notify', area: 'bell' },
  // Before the room-levels migration the setting stays hidden and nothing errors.
  { name: 'chat-room-notify', area: 'bell', variant: 'premigration', sharedEnv: { ROOM_NOTIFY_PREMIGRATION: '1' } },
  { name: 'chat-room-scroll', fixture: 'none' },
  // #500: choosing a room lands on its main conversation, not a reply thread.
  { name: 'chat-room-switch-main', timeout: 360 },
  // #496: no Postgres room watch while Ably is live; hidden tabs drop their channels.
  { name: 'chat-room-watch', env: ['ably'] },
  { name: 'chat-room-unread' },
  { name: 'chat-s03-dm', area: 'dms', fixture: 'chat-s03-fixture.mjs', env: ['attachments'] },
  { name: 'chat-s03-dm-intro', area: 'dms', fixture: 'chat-s03-fixture.mjs' },
  { name: 'chat-s03-reply', fixture: 'chat-s03-fixture.mjs' },
  { name: 'chat-s04-dm', area: 'dms', fixture: 'chat-s04-fixture.mjs' },
  { name: 'chat-s04-dm-identity', area: 'dms', fixture: 'chat-s04-fixture.mjs' },
  { name: 'chat-s04-room', fixture: 'chat-s04-fixture.mjs' },
  { name: 'chat-s05-attachments', fixture: 'chat-s05-fixture.mjs', env: ['attachments'] },
  { name: 'chat-s05-image-bounds', fixture: 'chat-s05-fixture.mjs', env: ['attachments'] },
  { name: 'chat-s05-media-size', fixture: 'chat-s05-fixture.mjs', env: ['attachments'] },
  { name: 'chat-s05-room-attachments', fixture: 'chat-s05-fixture.mjs', env: ['attachments'] },
  { name: 'chat-s06-dialogs', fixture: 'none' },
  { name: 'chat-s06-render', retired: 'A render benchmark against a fixed old commit (5f30f42) that rewrites docs/chat-s06-render-results.md; not a pass/fail check.' },
  { name: 'chat-s07-panels', db: 54478 },
  { name: 'chat-s07-pedro', fixture: 'none' },
  { name: 'chat-screenshot-view', env: ['attachments'] },
  { name: 'chat-search-jump', area: 'search' },
  { name: 'chat-self-identification' },
  { name: 'chat-self-identification-component', fixture: 'none' },
  { name: 'chat-shortscout-authorization' },
  { name: 'chat-shell-keep', env: ['attachments'] },
  { name: 'chat-signal-recovery', fixture: 'chat-recordings-fixture.mjs', db: 54545, portEnv: true },
  { name: 'chat-single-replies' },
  { name: 'chat-skip-latest', fixture: 'none' },
  // The same Quad fixture, plus the checks kept in chat-quad-advance- and chat-posting-links-quad-browser.mjs.
  { name: 'chat-skip-latest', variant: 'quad-advance', args: ['--quad-advance'], fixture: 'none' },
  { name: 'chat-skip-latest', variant: 'posting-links', args: ['--posting-links'], fixture: 'none' },
  { name: 'chat-social-label' },
  { name: 'chat-ss-link', fixture: 'none' },
  { name: 'chat-ss-search', area: 'search', env: ['cron'] },
  { name: 'chat-start-unread' },
  // #439: tags follow the person through a name change; its fixture defers the migration, then the test applies it.
  { name: 'chat-tags-follow-person' },
  { name: 'chat-thread-edit' },
  { name: 'chat-thread-live-replies' },
  { name: 'chat-thread-mentions' },
  { name: 'chat-thread-menu' },
  { name: 'chat-ticket-delete' },
  { name: 'chat-timings' },
  // #468: the Trading Desk mock-up (owner only): its own page, route and sample data; no database.
  { name: 'chat-trading-desk', area: 'desk', fixture: 'none', timeout: 300 },
  // Trading Desk Locates panel: mocked desk + locate routes via Puppeteer interception; no database.
  { name: 'chat-trading-desk-locates', area: 'desk', fixture: 'none', timeout: 300 },
  // #662: Trade from a Booker Stock Club alert, against a fake TradeZero order server the test runs itself: a connected
  // member places a Buy limit through the review step (accepted, then filled), a rejection shows TradeZero's reason, an
  // unknown result shows the check-the-desk message and exactly one order was sent, a double click sends one order,
  // a member who is not connected sees Connect, and a $1 club member sees the upgrade line and is refused by the order route.
  { name: 'chat-club-trade', area: 'desk', env: ['polygon', 'tradingDeskMembers', 'tradeZeroFake', 'alertTradeMembers'], timeout: 420, clock: '09:00' },
  { name: 'chat-typing', env: ['ably'] },
  { name: 'chat-u01-header', db: 54478 },
  { name: 'chat-unread-dms-button', area: 'dms', env: ['sidebarFolded'] },
  { name: 'chat-unread-opening', fixture: 'none' },
  { name: 'chat-unread-opening', variant: 'page', args: ['--page'], fixture: 'none' },
  // SWITCH-FAST: a room switch in one request lands exactly as it did with two (builds its own page).
  // One entry for each part of the test at each width (chat-room-switch-fast-cases.mjs; browserTestPlan.test.ts checks none is missing).
  { name: 'chat-room-switch-fast', variant: 'wide-first', args: ['--width=1440', '--part=first'], fixture: 'none', weight: 50 },
  { name: 'chat-room-switch-fast', variant: 'wide-bell', args: ['--width=1440', '--part=bell'], fixture: 'none', weight: 95 },
  { name: 'chat-room-switch-fast', variant: 'wide-kept', args: ['--width=1440', '--part=kept'], fixture: 'none', weight: 80 },
  { name: 'chat-room-switch-fast', variant: 'wide-away', args: ['--width=1440', '--part=away'], fixture: 'none', weight: 110 },
  { name: 'chat-room-switch-fast', variant: 'wide-device', args: ['--width=1440', '--part=device'], fixture: 'none', weight: 95 },
  { name: 'chat-room-switch-fast', variant: 'phone-first', args: ['--width=390', '--part=first'], fixture: 'none', weight: 50 },
  { name: 'chat-room-switch-fast', variant: 'phone-bell', args: ['--width=390', '--part=bell'], fixture: 'none', weight: 95 },
  { name: 'chat-room-switch-fast', variant: 'phone-kept', args: ['--width=390', '--part=kept'], fixture: 'none', weight: 80 },
  { name: 'chat-room-switch-fast', variant: 'phone-away', args: ['--width=390', '--part=away'], fixture: 'none', weight: 110 },
  { name: 'chat-room-switch-fast', variant: 'phone-device', args: ['--width=390', '--part=device'], fixture: 'none', weight: 95 },
  // Waits out up to five documented background refresh cycles (30-65 s each); takes 150-260 s on CI.
  { name: 'chat-user-name-updates', timeout: 420 },
  { name: 'chat-visible-notifications', area: 'bell' },
  { name: 'chat-visible-observer', fixture: 'none' },
  { name: 'chat-voice', env: ['voice'] },
  { name: 'chat-whats-new', area: 'whatsnew', env: ['whatsNew'] },
  { name: 'chat-whats-new-pictures', area: 'whatsnew', fixture: 'chat-whats-new-fixture.mjs', env: ['whatsNew'] },
  // D-304: What's New? placement (below pins, above Rooms), name, description line, still read-only.
  { name: 'chat-whats-new-placement', fixture: 'chat-whats-new-fixture.mjs' },
  { name: 'chat-developers', fixture: 'chat-developers-fixture.mjs' },
  // #454: the sidebar's Developers link (Pages) for members with developer access.
  { name: 'chat-developers-link' },
  // #330: Wren, a bot account limited to Developers.
  { name: 'chat-bot-badge' },
  // #450: agents: made on the developers page, Agent badge and "run by", blocked rooms, mute, pause.
  { name: 'chat-agents', timeout: 420 },
  // #340: LB Review, its bot, the nightly job and the daily gainers page.
  { name: 'chat-lb-review', area: 'gainers', env: ['gainersDaily'], timeout: 420 },
  // #341: Runner Watch, its feed, its report page and the admin switches.
  { name: 'chat-runner-watch', area: 'runner', env: ['runnerWatch'], timeout: 420 },
  // #567: The Options Guy Alerts room (Telegram ingest, Rockwell access rule, read-only for members, admin composer).
  { name: 'chat-options-alerts', env: ['optionsAlerts'] },
  { name: 'chat-sol-alerts', env: ['solAlerts'] },
  // The BSC Inner Circle room: its link through the club's email sign-in, its row, a post; the club alone and IC Short Sellers are kept out.
  { name: 'chat-inner-circle-room' },
  // #568: Public Webinar chat opens while a webinar is live there and closes when it ends (stand-in LiveKit).
  { name: 'chat-public-webinar-live-chat', env: ['livekit'], timeout: 300 },
  // #570: webinar attendees (live Watching list for admins on desktop & phone, Who watched after broadcast).
  { name: 'chat-stage-attendees', area: 'studio', env: ['ably', 'livekitAttendees'], timeout: 600, weight: 180 },
  // #546: Chat sidebar grouped by product (desktop + phone, member visibility, Short Selling News once, quick switcher).
  { name: 'chat-sidebar-products', env: ['sidebarFolded'] },
  // #573: pop-out host panel (two columns, collapsible Watching, Hands up, Polls, Stock on screen, narrow toggle).
  { name: 'chat-host-panel', area: 'studio', env: ['ably', 'livekitHostPanel'], timeout: 600, weight: 180 },
  // #574: Member Management page (named managers gate, name/email search, tags, access, live rooms, phone).
  { name: 'chat-member-management', area: 'billing', timeout: 360 },
  // #578: Short Selling News reports page (members only: front page, single report, room "All reports" link, access & phone layout).
  { name: 'chat-short-selling-news', area: 'ssnews', timeout: 360 },
  // #580: Connect ShortScout button on locked SS Mastermind sidebar row, /chat/access?product=ss, and hand-given member menu.
  { name: 'chat-connect-shortscout', env: ['sidebarFolded'], timeout: 360 },
  // #581: Webinar calendar (admin schedule CRUD, member /chat/calendar access filtering, room menu link, public .ics feed & phone layout).
  { name: 'chat-webinar-calendar', area: 'calendar', timeout: 360 },
  // NEON-589: Owner's one-row Desk Strip dashboard (/chat/desk-strip, /api/chat/desk-strip).
  { name: 'chat-desk-strip', area: 'deskstrip', env: ['deskStripOwner', 'polygon'], timeout: 360, clock: '10:30' },
  // NEON-595: Chat feature usage intake, /admin/usage tables & guard, and Desk Strip Most used today tile.
  { name: 'chat-feature-usage', env: ['deskStripOwner'], timeout: 360 },
  // Tasks (the owner's task site): the Apps row is a new-tab link, the page and a Six card show the site in a frame, phone;
  // a member has no row, page, card or frame and gets 404 from every route of the list the chat can draw itself.
  { name: 'chat-tasks', area: 'tasks', env: ['deskStripOwner'], timeout: 360, clock: '10:30' },
  // Live Chart: the owner's row, page, Dual pane and phone with made-up prices (candles, price, VWAP, SMA, pivot; a halt, a lost
  // stream, a failed load); a member has no row, page or pane and gets 404 from both routes.
  { name: 'chat-live-chart', area: 'live-chart', env: ['deskStripOwner', 'polygon'], timeout: 420, clock: '10:30' },
  // Pin apps to the sidebar: the owner pins Tasks from its card's bar (a new-tab link in Pinned, kept over a reload, unpinned),
  // a pinned Reader opens the Reader; a member cannot pin Tasks, and a saved row shows him nothing.
  { name: 'chat-pin-apps', env: ['deskStripOwner'], timeout: 360 },
  // Crash containment: a throwing DM inbox, message card, Quad pane or Trading Desk leaves the rest up (and an open order ticket untouched).
  // #659: so does one message, the top bar and the room list.
  { name: 'chat-crash-guards', env: ['helper'], timeout: 420 },
  // Weekly Crossword app: play, Check/Reveal, reload persistence, Archive, and phone on-screen keyboard.
  { name: 'chat-crossword', area: 'games', timeout: 300 },
  // Games: the Games row under Apps, the library's three cards, Blocks (keys, drop, pause, best score, phone buttons and swipe),
  // Backgammon (opening roll, move, Undo, Done, the computer's reply), and the Crossword's old link.
  { name: 'chat-games', area: 'games', timeout: 300 },
  // Studio host mini Gainers table: side column placement, gentle highlight on new alert, minimize persistence, 403 hide,
  // narrow layout, four themes, reduced motion. It waits out the real 15-second read and 8-second highlight several times.
  { name: 'chat-studio-gainers-mini', area: 'gainers', preload: 'chat-gainers-table-preload.mjs', env: ['deskStripOwner', 'polygon'], timeout: 600, clock: '09:00' },
  // Booker Bot DMs: the command-line tool, an unread DM with the bot label, the read-only line in
  // place of the composer, member sends refused, a second note arriving, block/unblock, phone.
  { name: 'chat-bot-dm', area: 'dms', timeout: 420 },
  // Superstar Shorts About card (collapsible + persisted) and "How the groups tested" tables on desktop and 390px phone.
  { name: 'chat-superstar-about', area: 'club' },
  // Superstar Shorts pop-up alert (toast): 200%+ only, click opens page, checkbox off/persist, ordinary member has it all, Stock Club message triggers the look, public-only guest silent & zero requests.
  // #665: also the Booker Stock Club alerts pop-up (off by default, one per alert, opens the alert in the room) and the "Show me an example" button.
  { name: 'chat-superstar-toast', area: 'club' },
  // Webinar follow-ups: /webinar/unsubscribe (valid, repeat, tampered, phone), one-click POST, admin Emails numbers on
  // /admin/webinar-registrations and the follow-up preview. No email is sent.
  { name: 'chat-webinar-followups', area: 'webinar', timeout: 300 },
  // Monday session reminders admin page (/admin/club-monday-reminders): non-admin refused, next session, previews,
  // audience, approve / change (send times follow) / re-approve / stale page / skip, test send, click link, phone. No email.
  { name: 'chat-club-monday-reminders', area: 'club', timeout: 300, clock: '15:00' },
  // Stock Club journal admin page (/admin/stock-club-alerts): non-admin sent away and refused the charts, days newest
  // first, posting order, Central and Eastern times, "by hand", charts, halt note, phone. Uses the Monday reminders
  // fixture for its /test/sql.
  { name: 'chat-stock-club-alerts', area: 'club', fixture: 'chat-club-monday-reminders-fixture.mjs' },
  // The members' Stock Club journal (/chat/club-journal): a club member has the Journal link at the top of the room
  // (computer and phone) and the journal with its charts, nothing admin-only; a member without the club has no link,
  // no page and no chart; a signed-out visitor is sent to sign in. Uses the Monday reminders fixture for its /test/sql.
  { name: 'chat-club-journal', area: 'club', fixture: 'chat-club-monday-reminders-fixture.mjs', timeout: 300 },
  { name: 'chat-club-reports', area: 'club', fixture: 'chat-club-monday-reminders-fixture.mjs', timeout: 300 },
  { name: 'chat-security-checks', area: 'security-checks', fixture: 'chat-security-checks-fixture.mjs', timeout: 300 },
  { name: 'chat-rockwell-journal', env: ['journal'], area: 'rockwell-journal', fixture: 'chat-rockwell-journal-fixture.mjs', timeout: 300 },
  // Rob Booker TV (/tv, tv.robbooker.com): rows, real view counts, details box without autoplay, Play, like/dislike,
  // series box, deep links, tv host routing, 1280 and 390 wide. Cloudflare Stream is stubbed inside the test.
  { name: 'chat-tv-home', area: 'tv', timeout: 360 },
  // Booker Stock Club apps: Free Willy (steps, code, Copy code), The $5,000 Project and Big Trades in Apps, Quad, phone.
  { name: 'chat-club-apps', area: 'club', timeout: 300 },
  // Big Trades: the issue list, one issue and back, an unreleased issue for admins only, no access without Inner Circle.
  { name: 'chat-big-trades', area: 'club', fixture: 'chat-club-monday-reminders-fixture.mjs', timeout: 300 },
  // Signed out at /chat?page=free-willy: the sign-in page keeps the page, and signing in lands on Free Willy
  // (1280 and 390 wide); a made-up or off-site page is dropped; no page is as before.
  { name: 'chat-login-keeps-page', timeout: 300 },
  // The public design vote as it ships (open, three screens of ten): signed-out voting by cookie, resume after a reload,
  // a forged pick refused, tall phone pictures never cropped, the finished page (code names only once finished, runners-up,
  // every design, how everyone voted, the one question, the prize draw, the offer card), a phone, no code name or email
  // in anything an unfinished voter's browser is sent, results and the CSV file for admins only, the draw shut until voting closes.
  { name: 'chat-design-vote', area: 'designvote', env: ['designVoteInDate'], timeout: 600 },
  // Goal Grid (/chat/goal-grid): fill cells (an area's two linked cells), keys, done, Saved, a reload keeps it; Tips with the
  // model stood in for (chat-goal-grid-preload.mjs): Add to grid fills the next empty cell, a friendly failure, what was sent;
  // zoom, Start over's two steps, print on one page; and on a phone the Grid and Tips tabs.
  { name: 'chat-goal-grid', area: 'goalgrid', env: ['goalGridTips'], timeout: 300 },
  // Your Bot (/chat/your-bot): Profile settings row, connect flow (1 -> 2a -> 2b -> 2c -> 7), room switches, pause, disconnect,
  // 403 ineligible state (8), and when BRING_AI_AUDIENCE is off: 404 not found and no Profile settings row.
  { name: 'chat-your-ai', variant: 'on', args: ['--mode=on'], env: ['bringAiMembers'], timeout: 300 },
  { name: 'chat-your-ai', variant: 'off', args: ['--mode=off'], timeout: 240 },
  // Private chat with Your Bot (/chat/your-ai/chat) and wake-up step: unread badge, wake save/test,
  // first visit suggestions, no-wake quiet link, waiting + knockIn retry, safe room links, timeout,
  // draft preservation with clientId, paused read-only history, clear conversation, and off = 404.
  { name: 'chat-your-ai-talk', variant: 'on', args: ['--mode=on'], env: ['bringAiMembers'], timeout: 300 },
  { name: 'chat-your-ai-talk', variant: 'off', args: ['--mode=off'], timeout: 240 },
  // Replies under your posts (Part C): settings card (off/ask/post + name_taken rename), private chat drafts
  // (waiting/posted/discarded/expired + refusal + double-tap + visibility refresh), room/thread byline & menus
  // (AI + owner Delete without Edit + member Mute this AI, developer agents unchanged), admin list, and off = 404.
  { name: 'chat-your-ai-replies', variant: 'on', args: ['--mode=on'], env: ['bringAiMembers'], timeout: 300 },
  { name: 'chat-your-ai-replies', variant: 'off', args: ['--mode=off'], timeout: 240 },
];
