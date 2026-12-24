// Games browser test fixture: the Crossword test's fixture (current schema, /test/sql) on this
// test's own ports (app 3765, db 54965). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54965';
process.env.CHAT_APP_PORT ||= '3765';
await import('./chat-crossword-fixture.mjs');
