// #601 sidebar scroll keep: the search-jump fixture (current schema, /test/sql and /test/identity)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54801';
process.env.CHAT_APP_PORT ||= '3601';
await import('./chat-search-jump-fixture.mjs');
