// #570 Webinar attendees: the search-jump fixture (current schema, every migration, /test/sql) on
// this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54770';
process.env.CHAT_APP_PORT ||= '3570';
await import('./chat-search-jump-fixture.mjs');
