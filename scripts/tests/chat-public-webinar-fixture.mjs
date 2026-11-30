// #549 Public Webinar open email-code door: the search-jump fixture (current schema, /test/sql) on
// this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54749';
process.env.CHAT_APP_PORT ||= '3549';
await import('./chat-search-jump-fixture.mjs');
