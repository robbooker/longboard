// Synthetic current-schema fixture with the ShortScout session and SQL controls.
process.env.CHAT_FIXTURE_PORT ||= '54987';
process.env.CHAT_APP_PORT ||= '3987';
await import('./chat-search-jump-fixture.mjs');
