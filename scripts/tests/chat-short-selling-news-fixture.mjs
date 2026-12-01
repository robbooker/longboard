// #578 Short Selling News reports page: search-jump fixture (current schema, /test/sql) on own ports.
// Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54778';
process.env.CHAT_APP_PORT ||= '3578';
await import('./chat-search-jump-fixture.mjs');
