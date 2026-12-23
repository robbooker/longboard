# Chat area walls

## In plain English

The chat is one app, but it is built in **areas**: Gainers, Booker Stock Club, DMs, TV and the
Trading Desk. Each area is a group of files that do one job.

A **wall** is a rule about which files may use which. Files inside an area can use each other
freely. Files outside it may use only a short, named list of that area's files: its **public
files**, the front door. Everything else in the area is private to it.

What that protects:

- **A change inside one area cannot quietly break another.** If someone reworks the inside of the
  Gainers Table, the Stock Club keeps working, because the club only ever touches Gainers' front
  door, and the front door did not move.
- **A builder (a person or an AI) working in one area knows which files are theirs to change.**
  The area's own files are fair game. Another area's files are not, and a public file is changed
  with care because others depend on it.
- **New files are covered the day they are added.** An area is defined by folders and name
  patterns, so a new file in an area's folder is behind its wall without anyone listing it.

The wall is checked automatically on every pull request. A new import that goes around a front
door fails the check with a message that names the file, the area it reached into, and what to do
instead.

Some older code already crosses these walls. Those crossings are written down, each with a reason,
on an **allowed** list (18 today, listed at the bottom under "To untangle later"). They keep
working. The wall's job for now is to stop *new* ones; the old ones get untangled one at a time.

The Trading Desk places real orders, so it has its own, stricter wall (it also limits what the
desk itself may lean on, and what its routes may load). That one is in `scripts/desk-wall/`.

## For builders

| What | Where |
| --- | --- |
| The areas, their public files, the allowed crossings | `scripts/area-walls/areas.json` |
| The check | `node scripts/area-walls/check.mjs` (CI: "Chat release checks", next to the desk wall) |
| The live map (files, public files and who uses them, allowed crossings) | `node scripts/area-walls/check.mjs --map` |
| Its tests | `lib/__tests__/areaWalls.test.ts` |
| Tests for one area | `npm run test:area -- gainers` |
| The Trading Desk's wall | `scripts/desk-wall/rules.json`, `scripts/desk-wall/check.mjs`, `lib/__tests__/deskWall.test.ts` |

### The rule

A file outside an area may import only that area's `public` files. A public file can carry
`onlyFrom`: then only those importers may use it (a page component is public for the chat screen
that opens it, not for everyone). Any other import into the area fails unless it is on the area's
`allowed` list (`from`, `mayImport`, `reason`).

- Files in one area import each other freely. Shared code (any file in no area) is free for all.
- Type-only imports, re-exports and `import("...")` all count.
- Test files (`__tests__`, `*.test.*`, `scripts/tests/`) are not checked: a test may reach inside.
- An import the check cannot follow inside an area (`import(someVariable)`, or a path to no file) fails.
- The lists cannot rot. These fail too: an allowed crossing that is no longer used; a public file
  nothing outside uses any more; an `onlyFrom` importer that no longer imports its public file; a
  listed file that is gone; a file that matches two areas.
- The check reads `app/`, `components/`, `content/`, `lib/`, `scripts/`, `types/` and
  `middleware.ts`, so a file in any of them cannot be used to pass an inner file along.

### When the check fails on your pull request

1. Can you get what you need from one of the area's public files? Import it from there.
2. Is the piece really shared (a helper, a shape, a label)? Move it to a file that belongs to no
   area and import it from both sides.
3. Only if neither works: add the crossing to `allowed` for that area with a reason, add a line
   under "To untangle later" below (a test checks it is there), and say why in the pull request.

Making a file public is a decision, not a fix: others will depend on it from then on. Keep public
files small and free of database or network code where you can.

### The areas

Counts are code files, on the day this was written. `--map` prints today's.

#### Gainers (`gainers`, 77 files)

The Gainers Table, the gainers room's alerts and news, the balloons, the lookups that fill in each
stock's facts, and the daily gainers page.

Lives in: `lib/chatGainers*`, `lib/gainerBalloons/`, `lib/gainersLevels*`, `lib/gainersLookup*`,
`lib/gainersIbFtp.ts`, `lib/studioGainersMini.ts`, `components/chat/ChatGainers*`,
`components/chat/GainersAlertNews*`, `components/chat/balloons/`,
`components/chat/useMiniGainersFeed.ts`, `components/gainers/`, `app/gainers/`,
`app/api/chat/gainers/`, `app/api/chat/balloons/`, `app/api/cron/gainers-lookup/`,
`scripts/gainers/`, `scripts/gainers-daily/`, `scripts/gainers-lookup/`.

Not in it: `lib/gainers/`, `app/api/gainers/` and `app/api/charts/gainers/` (the older Longboard
dashboard's own gainers feed), `lib/fonts/gainersFonts.ts` (used by many pages), Runner Risk Watch,
and the Studio's and the desk's own small gainers panels (they use the two public files below).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatGainersTable.tsx` | The Gainers Table page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/balloons/GainerBalloons.tsx` | The balloons page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/GainersAlertNews.tsx` | The news line under a gainers alert | Only `RoomMessageRow.tsx` |
| `components/chat/useMiniGainersFeed.ts` | The feed behind the small gainers list | Anyone (today: the Studio, the Trading Desk) |
| `lib/studioGainersMini.ts` | Labels and sorting for the small gainers list | Anyone (today: the Studio, the Trading Desk) |
| `lib/chatGainersFacts.ts` | The shape of a stock's facts; price, change and volume labels | Anyone (today: 16 files in the club, the stage, Desk Strip, toasts, news) |
| `lib/chatGainersBorrow.ts` | The shape of a borrow quote and its labels | Anyone (today: the club, Superstar Shorts, the stage, desk locates) |
| `lib/chatGainersAlertNews.ts` | Adds the news line to alerts when history is read | Anyone (today: `lib/chatReads/history.ts`, `lib/publicChat.ts`) |

Allowed crossings: 15 (below).

#### Booker Stock Club (`club`, 37 files)

The club's alerts and cards, the club admin panel, the alerts journal, the Monday reminders, the
club apps (Free Willy, The $5,000 Project, Big Trades) and Superstar Shorts.

Lives in: `lib/stockClub*`, `lib/club/`, `lib/chatClub*`, `lib/clubApps*`, `lib/superstarShorts*`,
`lib/freeWilly*`, `components/chat/StockClub*`, `components/chat/clubApps/`,
`components/chat/superstar/`, `app/api/chat/club/`, `app/api/chat/superstar/`,
`app/api/chat/free-willy/`, `app/api/cron/stock-club/`, `app/api/cron/club-monday-reminders/`,
`app/api/admin/club-monday-reminders/`, `app/api/admin/stock-club-alerts/`, `app/api/club/`,
`app/admin/club-monday-reminders/`, `app/admin/stock-club-alerts/`, `app/chat/superstar/`,
`scripts/club/`.

Not in it: joining, paying and member records (`lib/members/`, `components/members/`,
`app/join/`, `app/api/members/`). That is membership, a separate job with no wall yet.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/StockClubAdmin.tsx` | The club admin panel | Only `PublicChat.tsx` |
| `components/chat/StockClubCard.tsx` | The club alert card | Only `RoomMessageRow.tsx` |
| `components/chat/clubApps/ClubAppPage.tsx` | The club app pages | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/superstar/SuperstarShorts.tsx` | The Superstar Shorts page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `lib/clubApps.ts` | The names and ids of the club apps | Anyone |
| `lib/clubAppsAccess.ts` | Who may open each club app | Anyone (today: the Apps list, the upgrade page rules) |
| `lib/superstarShortsAccess.ts` | Who may open Superstar Shorts | Anyone (today: the Apps list, Booker Bot, activity) |
| `lib/superstarShorts.ts` | The shape of a Superstar Shorts card and its tiers | Anyone (today: the pop-up alerts) |
| `lib/stockClub.ts` | The club bot's name, the room description, the shape of a pick | Anyone (today: the message row, the top bar) |
| `lib/chatClubLive.ts` | Is the club's chat open right now? | Anyone (today: the two routes that post messages) |
| `lib/chatClubWebinarClear.ts` | Clears the club's webinar chat when due | Anyone (today: the push cron, the stage notifier) |
| `lib/stockClubReportHook.ts` | The one call made when a morning report is saved | Only `lib/morning-report/service.ts` |

Allowed crossings: 3 (below).

#### DMs (`dms`, 19 files)

Direct messages: the inbox, the threads, starting a DM, the unread DMs button and sound, and
Booker Bot's DMs.

Lives in: `lib/chatDirectMessages*`, `lib/chatDm*`, `lib/chatUnreadDms*`, `lib/dmSound.ts`,
`lib/chatBotDm.ts`, `lib/chatReads/inbox.ts`, `components/chat/Direct*`,
`components/chat/StartDirectMessage*`, `components/chat/UnreadDmsButton*`,
`components/chat/cards/DmInboxCard*`, `components/chat/hooks/useDmSound.ts`,
`components/chat/hooks/useMultiViewDms.ts`, `app/api/chat/inbox/`, `app/api/chat/dm-members/`.

Not in it: the parts of a DM that are plain chat and shared with rooms (the composer, attachments,
reactions, push, the outbox). DMs use those; they belong to no area.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/DirectInbox.tsx` | The DM inbox and threads | Only `PublicChat.tsx` |
| `components/chat/StartDirectMessage.tsx` | The start-a-DM box | Only `room/RoomNav.tsx` |
| `components/chat/UnreadDmsButton.tsx` | The unread DMs button | Anyone (today: the top bar, Quad, Six) |
| `components/chat/cards/DmInboxCard.tsx` | The inbox as a card | Anyone (today: Quad, the card list) |
| `components/chat/hooks/useDmSound.ts` | The new-DM sound | Anyone (today: Quad, Six) |
| `components/chat/hooks/useMultiViewDms.ts` | Unread DM counts for the multi-room views | Anyone (today: Quad, Six) |
| `lib/chatDirectMessages.ts` | The shape of a member, a conversation and a DM; DM error names | Anyone (today: 23 files across the chat) |
| `lib/chatUnreadDms.ts` | The unread count and the "show my DMs" signal | Anyone (today: the chat screen, the top bar) |
| `lib/chatBotDm.ts` | Sends a DM from Booker Bot | Anyone (today: the club's Monday reminders, two scripts) |
| `lib/chatReads/inbox.ts` | The inbox read | Anyone (today: the combined updates route, the card options) |

Allowed crossings: none.

#### TV (`tv`, 44 files)

Rob Booker TV (the `/tv` pages and tv.robbooker.com) and Booker Tube (the video picks page in chat).

Lives in: `app/tv/`, `app/api/tv/`, `components/tv/`, `lib/tv/`, `lib/fonts/tvFonts.ts`,
`scripts/tv/`, `lib/videoPicks*`, `components/chat/videoPicks/`, `app/api/chat/video-picks/`,
`app/api/cron/video-picks/`.

Not in it: recordings that play inside rooms, the stage, the Studio and webinar watch pages (live
video, a different job), and the older `app/watch/` page.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/videoPicks/VideoPicksPage.tsx` | The Booker Tube page | Only `ChatPageView.tsx` |
| `lib/tv/host.ts` | Is this request for tv.robbooker.com? | Anyone (today: `middleware.ts`, OneSignal, the Pedro loader) |

Allowed crossings: none. TV imports nothing from the other areas.

#### Trading Desk (`desk`, 40 files)

Its own wall and its own lists: `scripts/desk-wall/rules.json`. No file is in both the desk and
one of the areas above (a test checks it).

### Tests by area

```
npm run test:area                        the areas, with how many tests each has
npm run test:area -- gainers             run Gainers' unit tests, and name its browser tests
npm run test:area -- gainers --list      only list them
npm run test:area -- gainers --browser   unit tests, then its browser tests too (slow)
```

Areas: `gainers`, `club`, `dms`, `tv`, `desk`.

- **Unit tests** are found, not listed: every `lib/**/__tests__/*.test.ts` file that imports one
  of the area's files. (An area can name extras under `"tests"` in `areas.json`.)
- **Browser tests** are tagged in `scripts/tests/browser-manifest.mjs`: `area: 'gainers'`.
  Tag a new browser test when it belongs to an area. A test may be left untagged.

The tags only pick tests for a person to run. CI runs every test on every pull request, as before.

## To untangle later

Every crossing on an `allowed` list today. Each one is a place where a change inside one area can
still break something outside it. When one is fixed, the check fails until its line is taken off
the list in `areas.json`; take it off here too.

### Into Gainers (15)

Worst first.

| From | Reaches into | Why, and the way out |
| --- | --- | --- |
| `lib/stockClubServer.ts`, `lib/superstarShortsServer.ts`, `app/api/chat/club/pick/route.ts` | `lib/chatGainersBorrowDb.ts` | The club and Superstar Shorts read Gainers' borrow table code directly. Way out: a small public read for borrow quotes. |
| `app/api/chat/stage/stock/route.ts`, `lib/deskStripServer.ts`, `lib/deskStrip.ts` (type only) | `lib/chatGainersQuotes.ts` | The stage's stock panel and Desk Strip use Gainers' price lookup. Way out: a shared quotes file. |
| `app/api/chat/stage/stock/route.ts` | `lib/chatGainersShares.ts` | The stage's stock panel uses Gainers' share-count lookup. Way out: the same shared quotes file. |
| `app/api/chat/runner-watch/route.ts`, `app/api/chat/trading-desk/feed/route.ts`, `app/api/producer/morning/route.ts`, `lib/chatOptions.ts` | `lib/chatGainers.ts` | Four unrelated feeds borrow the secret-token check (`gainersAuthorized`). Way out: move the check to a shared file. |
| `components/chat/stage/StageStockPanel.tsx` | `lib/chatGainersRowNews.ts` | The stage's stock panel reads news in the table's row format. Way out: make that shape public or shared. |
| `app/api/chat/member/location/route.ts` | `lib/gainerBalloons/places.server.ts` | The member's location picker searches the balloons' list of places. Way out: a shared places file. |
| `lib/chatMemberLocation.ts` | `lib/gainerBalloons/clock.ts` | The member's location uses the balloons' time-zone helper. Way out: a shared helper. |
| `scripts/trading-desk-feed/feed.mjs` | `scripts/gainers-lookup/tz-env.mjs` | The desk feed program reads TradeZero settings with the lookup program's helper. Way out: a shared scripts folder. |

### Into Booker Stock Club (3)

| From | Reaches into | Why, and the way out |
| --- | --- | --- |
| `lib/chatGainersLookup.ts` | `lib/stockClubServer.ts` | The gainers lookup asks the club's server code which tickers the club still needs (`clubLookupNeeds`), so a club server change can break the lookup. Way out: the club hands its needs over through a small public file. |
| `lib/gainersLevels.ts`, `lib/gainersLevelsServer.ts` | `lib/stockClubLevels.ts` | Gainers' levels use the club's pivot maths and bar shapes. Way out: move the shared maths to a file that belongs to no area. |

### Worth a look, though the wall allows it

- Gainers and the club lean on each other in both directions (the club reads Gainers' borrow
  quotes and facts; the gainers lookup and levels read club code). The three lines marked above
  are the ones to cut first.
- `lib/chatGainersFacts.ts`, `lib/chatGainersBorrow.ts` and `lib/chatDirectMessages.ts` are public
  and used very widely. They are shapes and labels with no database code, which is the right kind
  of public file, but a change to any of them touches many areas: treat them as shared.
