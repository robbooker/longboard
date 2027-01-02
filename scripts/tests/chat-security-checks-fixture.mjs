// Current-schema synthetic sign-ins and /test/sql on this test's own ports.
process.env.CHAT_FIXTURE_PORT ||= '54798';
process.env.CHAT_APP_PORT ||= '3598';
await import('./chat-search-jump-fixture.mjs');
