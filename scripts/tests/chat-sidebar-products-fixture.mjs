// #546 Chat sidebar grouped by product: the search-jump fixture (current schema, /test/sql)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54746';
process.env.CHAT_APP_PORT ||= '3546';
await import('./chat-search-jump-fixture.mjs');
