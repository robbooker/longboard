// The cases of chat-room-switch-fast-browser.mjs, in the parts it is run in. Each part is a page of its
// own (twice: the one-request switch off, then on), and each part at each width is one entry of
// browser-manifest.mjs, so no entry is long: the test's waits are timing budgets, three times longer
// on CI (CHAT_TIMING_SCALE). The test fails if a part does not make exactly its cases, and
// lib/__tests__/browserTestPlan.test.ts fails if a part at a width has no manifest entry or has two.
export const WIDTHS = { wide: 1440, phone: 390 };
export const STALE = 'kept, unread in the newest page, bell not yet updated';
export const EARLY = 'kept, unread above the first rows drawn, bell not yet updated, answer at once';
export const AWAY = ['kept, replies arrived while away', 'kept, replies arrived while away, bell not yet updated'];
export const PARTS = {
  first: ['first visit, nothing unread', 'kept, nothing unread', 'kept, unread in the newest page'],
  bell: [STALE, EARLY, 'kept, unread in the newest page, slow bell'],
  kept: ['kept, unread older than the newest page', 'kept, unread in a reply', 'kept, landing message deleted'],
  away: AWAY,
  device: [
    'kept by the device, unread in the newest page',
    'first visit, unread in the newest page',
    'first visit, unread older than the newest page',
  ],
};
export const CASES = Object.values(PARTS).flat();
