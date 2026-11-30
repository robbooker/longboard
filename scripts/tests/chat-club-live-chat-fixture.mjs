// #562 Booker Stock Club live chat: the search-jump fixture (current schema, /test/sql and
// /test/identity) on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT||='54762';process.env.CHAT_APP_PORT||='3562';
await import('./chat-search-jump-fixture.mjs');
