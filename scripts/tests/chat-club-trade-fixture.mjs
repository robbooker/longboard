// #662 Trade from a Booker Stock Club alert browser test fixture (ports 3662 / 54862): the Monday
// reminders fixture (the shared chat fixture plus POST /test/sql) on this test's own ports.
// Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54862';
process.env.CHAT_APP_PORT ||= '3662';
await import('./chat-club-monday-reminders-fixture.mjs');
