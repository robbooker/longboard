// Pin apps browser test fixture: the Tasks fixture (current schema, every migration, /test/sql)
// on this test's own ports (app 3646, db 54846). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54846';
process.env.CHAT_APP_PORT ||= '3646';
await import('./chat-tasks-fixture.mjs');
