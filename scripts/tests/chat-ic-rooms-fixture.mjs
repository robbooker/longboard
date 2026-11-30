// #550 IC Short Sellers rooms + /join/ic closed door: the search-jump fixture (current schema, /test/sql)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54750';
process.env.CHAT_APP_PORT ||= '3550';
await import('./chat-search-jump-fixture.mjs');
