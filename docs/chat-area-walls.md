# Chat area walls

## In plain English

The chat is one app, but it is built in **areas**: Gainers, Booker Stock Club, DMs, TV,
Membership and Billing, Webinar Sign-up, Calendar of Events, Reader, Tasks, Search, What's New,
and the Trading Desk. Each area is a group of files that do one job.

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
on an **allowed** list (9 today, listed at the bottom under "To untangle later"). They keep
working. The wall's job for now is to stop *new* ones; the old ones get untangled one at a time.

The Trading Desk places real orders, so it has its own, stricter wall (it also limits what the
desk itself may lean on, and what its routes may load). That one is in `scripts/desk-wall/`.

Membership and Billing is where a mistake costs real money, so its front door is one file:
`lib/memberAccess.ts`, which only answers "what has this member bought?". The code that talks to
Stripe, records purchases, refunds and chargebacks, and grants access is private to the area.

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

#### Gainers (`gainers`, 74 files)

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
and the Studio's and the desk's own small gainers panels (they use the public files below). The
price lookup and the share-count lookup (`lib/marketQuotes.ts`, `lib/marketShares.ts`) and the
TradeZero settings reader (`scripts/lib/tz-env.mjs`) are shared: the stage, Desk Strip and the desk
feed use them as well, so they belong to no area.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatGainersTable.tsx` | The Gainers Table page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/balloons/GainerBalloons.tsx` | The balloons page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/GainersAlertNews.tsx` | The news line under a gainers alert | Only `RoomMessageRow.tsx` |
| `components/chat/useMiniGainersFeed.ts` | The feed behind the small gainers list | Anyone (today: the Studio, the Trading Desk) |
| `lib/studioGainersMini.ts` | Labels and sorting for the small gainers list | Anyone (today: the Studio, the Trading Desk) |
| `lib/chatGainersFacts.ts` | The shape of a stock's facts; price, change and volume labels | Anyone (today: 16 files in the club, the stage, Desk Strip, toasts, news) |
| `lib/chatGainersBorrow.ts` | The shape of a borrow quote and its labels | Anyone (today: the club, Superstar Shorts, the stage, desk locates) |
| `lib/chatGainersBorrowDb.ts` | The one read of a day's stored borrow quotes (`borrowForDay`); read only | Anyone (today: the club, Superstar Shorts) |
| `lib/chatGainersAlertNews.ts` | Adds the news line to alerts when history is read | Anyone (today: `lib/chatReads/history.ts`, `lib/publicChat.ts`) |
| `lib/chatGainersRowNews.ts` | The shape of a stock's press-release list and its labels | Only `stage/StageStockPanel.tsx` |
| `lib/gainerBalloons/places.server.ts` | The search of the balloons' list of U.S. places, and its rate limit; server only, no database | Only `app/api/chat/member/location/route.ts` |

Allowed crossings: none.

#### Booker Stock Club (`club`, 44 files)

The club's alerts and cards, the club admin panel, the alerts journal, the Monday reminders, the
club apps (Free Willy, The $5,000 Project, Big Trades) and Superstar Shorts.

Lives in: `lib/stockClub*`, `lib/club/`, `lib/chatClub*`, `lib/clubApps*`, `lib/superstarShorts*`,
`lib/freeWilly*`, `components/chat/StockClub*`, `components/chat/clubApps/`,
`components/chat/superstar/`, `app/api/chat/club/`, `app/api/chat/superstar/`,
`app/api/chat/free-willy/`, `app/api/cron/stock-club/`, `app/api/cron/club-monday-reminders/`,
`app/api/admin/club-monday-reminders/`, `app/api/admin/stock-club-alerts/`, `app/api/club/`,
`app/admin/club-monday-reminders/`, `app/admin/stock-club-alerts/`, `app/chat/superstar/`,
`app/chat/club-journal/`, `scripts/club/`.

Not in it: joining, paying and member records (`lib/members/`, `components/members/`,
`app/join/`, `app/api/members/`). That is Membership and Billing, below.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/StockClubAdmin.tsx` | The club admin panel | Only `PublicChat.tsx` |
| `components/chat/StockClubJournalLink.tsx` | The Journal link at the top of the club room | Only `room/ChatHeader.tsx` |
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
| `lib/stockClubLookupNeeds.ts` | Which club tickers the gainers lookup still has to look up (`clubLookupNeeds`) | Only `lib/chatGainersLookup.ts` |

Allowed crossings: none.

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

#### Membership and Billing (`billing`, 51 files)

What people pay for and what it opens: the Stripe webhook and what each Stripe event does to the
member records (purchases, refunds, chargebacks), the entitlements those records grant, the Inner
Circle upgrade, the join and welcome pages and emails, the email-code sign-in doors, and Member
Management.

Lives in: `lib/members/`, `lib/memberAccess.ts`, `lib/memberManagerAuth.ts`,
`components/members/`, `app/join/`, `app/members/`, `app/chat/upgrade/`, `app/admin/members/`,
`app/api/members/`, `app/api/admin/members/`, `app/api/stripe/`, `app/api/cron/member-welcomes/`,
`app/api/cron/member-access-reminders/`, `scripts/members/`.

Not in it, and why:

- `lib/chatAccess.ts` and `lib/chatAuth.ts`: the room rules and the chat sign-in. Nearly every
  chat file uses them, and they get what a member bought through the front door.
- Each feature's own gate (`lib/readerAccess.ts`, `lib/clubAppsAccess.ts`,
  `lib/tradingDeskAccess.ts`, `lib/crosswordAccess.ts` and the like): they belong to their
  feature and ask the front door.
- ShortScout and Longboard membership checks (`lib/shortscoutMembership.ts`,
  `lib/chatMembershipExport.ts`, `lib/shortscoutPolicy.ts`) and the LB / SS badges
  (`lib/chatMemberships*.ts`, `components/chat/MembershipBadges.tsx`): who someone is on another
  site, not something bought here.
- The "Get access" page (`lib/chatProductAccess.ts`, `app/chat/access/`): contact details only.
- The webinar's payment links (`lib/webinar/offerLink.ts`, `lib/webinar/secondPaycheckMedia.ts`)
  and the newsletter sign-up (`app/api/subscribe/`, Kit): web addresses and a mailing list. No
  Kit tagging runs on a membership change today; when it is built it belongs in this area.
- The mailer every email goes out through (`lib/mail/mailer.ts`, `lib/mail/replyTo.ts`) and the
  plain parts of a sign-in link (`lib/signInLinks.ts`: the token's format and the link addresses;
  no database). They are shared; `lib/members/welcome.ts` passes them on for the member emails.
- The database rules themselves (`supabase/migrations/`): the check reads code, not SQL.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/memberAccess.ts` | What has this member bought? The entitlement key names, the check on a signed-in request, the read of a member's active keys, and the email and key tidy-up helpers. Read only | Anyone (today: the room rules, the chat sign-in, the club apps' gate, the desk's gate, TV and webinar sign-up) |

Allowed crossings: 5 (below). None of them imports the Stripe webhook, the Stripe client, the
Stripe event handling, the member store, the chargeback rules or Member Management
(`app/api/stripe/`, `lib/members/stripeApi.ts`, `stripeEvents.ts`, `memberStore.ts`,
`disputes.ts`, `admin.ts`); a test keeps it that way. They do import `lib/members/welcome.ts`,
`join.ts` and `upgrade.ts`, which hold more than the callers use, and one of them writes a member
table: `lib/club/mondayReminderStore.ts` makes one-tap sign-in links (`issueWelcomeToken`), which
adds a row to `member_welcome_tokens`. See "To untangle later" and "Known limits".

#### Webinar Sign-up (`webinar`, 50 files)

The briefing webinar that sells the club: its sign-up page and watch page (`/webinar`), the
confirmation, reminder and follow-up emails, unsubscribing, and the registrations, email and sales
numbers admins see.

Lives in: `lib/webinar/`, `components/webinar/`, `app/webinar/`, `app/api/webinar/`,
`app/api/cron/webinar-followups/`, `app/api/cron/webinar-reminders/`,
`app/admin/webinar-registrations/`, `app/api/admin/webinar-registrations/`,
`app/api/admin/webinar/`, `scripts/webinar/`.

Not in it: live webinars in chat rooms (the stage, the Studio, LiveKit: no wall yet), the schedule
of live webinars (Calendar of Events, below), and the sign-up rate limit (`lib/signupRateLimit.ts`,
shared: the TV sign-up uses it too).

Public files: none. Nothing outside needs a front door here except the four crossings below.

Allowed crossings: 4 (below). Two are TV's emails borrowing the webinar email frame, two are the
member access reminders borrowing the follow-ups' quiet-hours rule.

#### Calendar of Events (`calendar`, 20 files)

The schedule of live webinars: the series and dates admins keep, the Calendar page members see, the
calendar feeds people subscribe to, and the "Go live" list built from the schedule.

Lives in: `lib/webinarCalendar/`, `lib/chatWebinarSchedule*`, `components/chat/webinarCalendar/`,
`app/chat/calendar/`, `app/calendar/`, `app/api/chat/pages/webinar-calendar/`,
`app/admin/webinar-schedule/`, `app/api/admin/webinar-schedule/`.

Not in it: the other chat pages and the page list itself (`lib/chatPages*`, `ChatPageView.tsx`),
and the add-to-calendar file for the briefing (`app/api/webinar/calendar/`, Webinar Sign-up).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/webinarCalendar/WebinarCalendarPage.tsx` | The Calendar page | Only `ChatPageView.tsx` and `cards/cardComponents.tsx` |
| `lib/chatWebinarSchedule.ts` | The shape of the Go live list, and how to build and label it; no database | Anyone (today: the chat screen, the sidebar, the Go live list) |
| `lib/chatWebinarScheduleServer.ts` | The one read of the schedule behind the Go live list | Only `app/chat/page.tsx` |
| `lib/webinarCalendar/ics.ts` | The shape of a series and a date; date and time-zone maths (Central time, weekdays, next dates); no database | Anyone (today: the Helper, Desk Strip, usage keys, the club's Monday reminders) |
| `lib/webinarCalendar/load.ts` | The read of the saved schedule; read only | Only `lib/chatHelperWebinars.ts` and `lib/deskStripServer.ts` |
| `lib/webinarCalendar/validate.ts` | A room's display name for the schedule (`roomLabelForSlug`) | Only `lib/chatHelperWebinars.ts` |

Allowed crossings: none.

#### Reader (`reader`, 17 files)

The Reader: the library of books, the reading screen, each member's place in a book, and adding
and ordering books.

Lives in: `lib/reader*`, `components/reader/`, `app/reader/`, `app/api/chat/reader/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/reader/ReaderLibrary.tsx` | The Reader's library page | Only `PublicChat.tsx` |
| `components/reader/ReaderPane.tsx` | The Reader as a card | Only `cards/cardComponents.tsx` |
| `lib/readerAccess.ts` | Who may open the Reader | Only `lib/chatApps.server.ts` |

Allowed crossings: none.

#### Tasks (`tasks`, 14 files)

The Tasks app: the task list and its page, who may open it, and the import from the older to-do site.

Lives in: `lib/chatTasks*`, `components/chat/tasks/`, `app/api/chat/tasks/`, `scripts/tasks/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/tasks/TasksApp.tsx` | The Tasks page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `lib/chatTasksAccess.ts` | Who may open Tasks | Only `lib/chatApps.server.ts` |

Allowed crossings: none.

#### Search (`search`, 6 files)

Message search: the search box and its results, where a search may look, and the index that
search by meaning reads.

Lives in: `lib/chatSearchScopes.ts`, `lib/chatEmbeddings.ts`, `components/chat/ChatSearch*`,
`app/api/chat/search/`, `app/api/cron/chat-index/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatSearch.tsx` | The search box and its results | Only `PublicChat.tsx` |

Allowed crossings: none.

#### What's New (`whatsnew`, 5 files)

The What's New notes: the route that posts a note and its pictures when a change goes live, and
the scripts that send them.

Lives in: `lib/chatWhatsNew*`, `app/api/chat/whats-new/`, `scripts/whats-new/`.

Public files: none. Nothing outside imports it. Allowed crossings: none.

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

Areas: `gainers`, `club`, `dms`, `tv`, `billing`, `webinar`, `calendar`, `reader`, `tasks`, `search`,
`whatsnew`, `desk`.

- **Unit tests** are found, not listed: every `lib/**/__tests__/*.test.ts` file that imports one
  of the area's files. (An area can name extras under `"tests"` in `areas.json`.)
- **Browser tests** are tagged in `scripts/tests/browser-manifest.mjs`: `area: 'gainers'`.
  Tag a new browser test when it belongs to an area. A test may be left untagged.

The tags only pick tests for a person to run. CI runs every test on every pull request, as before.

## To untangle later

Every crossing on an `allowed` list today. Each one is a place where a change inside one area can
still break something outside it. When one is fixed, the check fails until its line is taken off
the list in `areas.json`; take it off here too.

### Into Gainers (0)

None left. The price and share-count lookups and the TradeZero settings reader moved to shared
files, and the balloons' place search became a public file for the one route that uses it. It was
not moved: it leans on the balloons' weather default (`NEW_YORK` in `lib/gainerBalloons/weather.ts`).

### Into Booker Stock Club (0)

None left.

### Into Membership and Billing (5)

The mailer and the plain parts of a sign-in link moved to shared files (`lib/mail/mailer.ts`,
`lib/signInLinks.ts`), which took 14 crossings off this list. Four were left, and the alert-trade route added a fifth. The first cannot be fixed by a move: it
needs a new public file, which is a decision about the front door. The others were not part
of the mailer move and have not been tried yet.

An allowed crossing is per file, not per function. So the one importer of `welcome.ts` below is
allowed to import *anything* in it, and that file also holds the purchase emails:
`deliverPurchaseWelcome`, `retryPurchaseWelcomes`, `welcomeAfterWebhook`. It could start calling
those and the wall would not notice. The same holds for the one allowed importer of
`lib/members/join.ts` (the sign-in codes) and the three of `lib/members/upgrade.ts` (the payment
links and the purchase reference). Once these five are gone, the three files can join the list a
test keeps closed to every allowed crossing (the `sealed` list in
`lib/__tests__/areaWalls.test.ts`). They cannot be on it before then.

None of the 5 imports the Stripe webhook, the Stripe client, the Stripe event handling, the member
store, the chargeback rules or Member Management.

| From | Reaches into | Why, and the way out |
| --- | --- | --- |
| `lib/club/mondayReminderStore.ts` | `lib/members/welcome.ts` | The club's Monday reminders make each member's one-tap sign-in link and unsubscribe links (`issueWelcomeToken`, `supabaseWelcomeStore`, `promoUnsubscribeLinks`). Making a link adds a row to `member_welcome_tokens`: the one allowed crossing that writes a member table. Stays because the token store is member-record code and must not leave the area. Way out: a small public file that makes a member sign-in link. |
| `lib/club/mondayReminderStore.ts` | `lib/members/join.ts` | The Monday reminders ask whether an email has a Rob Booker account (a read of profiles). Way out: a shared account-lookup file. |
| `app/chat/page.tsx` | `lib/members/upgrade.ts` | The chat screen asks whether to show the "Upgrade to Inner Circle" row. Way out: a small public file that offers only that question. |
| `lib/tradingDeskAccess.ts` | `lib/members/upgrade.ts` | The desk's access rule uses the Inner Circle entitlement's name (a constant). Way out: name it in `lib/memberAccess.ts` beside the other keys. |
| `app/api/trading-desk/tradezero/alert/route.ts` | `lib/members/upgrade.ts` | The line under a Booker Stock Club alert ("Upgrade to trade this directly from the alert.") links to the upgrade page only when that page would offer this member the Inner Circle: the same read-only question the chat screen asks. Way out: the same small public file that offers only that question. |

### Into Webinar Sign-up (4)

The sign-up rate limit moved to a shared file (`lib/signupRateLimit.ts`), which took TV's two
imports of it off this list before it was written. Four are left. Each needs a piece cut out of a
larger file, so they were left for a later step.

As above, an allowed crossing is per file: the two TV files may import anything in
`lib/webinar/register.ts` (which also holds the registration store), and the two reminder files
anything in `lib/webinar/followupEngine.ts` (which also sends the follow-ups).

| From | Reaches into | Why, and the way out |
| --- | --- | --- |
| `lib/tv/subscribe.ts` | `lib/webinar/register.ts` | The TV sign-up email is built with the webinar emails' page frame (`renderWebinarEmailHtml`, `escapeHtml`, `WEBINAR_EMAIL_FROM_NAME`; text only, no database). To untangle later: move the email frame out of `register.ts` into its own small file and make that public. |
| `lib/tv/newEpisodeEmail.ts` | `lib/webinar/register.ts` | The TV new-episode email uses the same email frame. To untangle later: the same small public file. |
| `lib/members/accessReminders.ts` | `lib/webinar/followupEngine.ts` | The member access reminders hold their emails overnight with the follow-ups' quiet-hours rule (`isFollowupQuietHours`, 9 PM to 8 AM Eastern; a time check, no database). To untangle later: move the rule and its two hour settings (`lib/webinar/followups.ts`) to a shared mail file. |
| `scripts/members/access-reminders-dry-run.ts` | `lib/webinar/followupEngine.ts` | The access reminders' dry run prints whether it is quiet hours, with the same rule. To untangle later: the same shared mail file. |

### Into Calendar of Events, Reader, Tasks, Search and What's New (0)

None.

### Worth a look, though the wall allows it

- Membership and Billing leans on shared chat code that has no wall: the chat sign-in
  (`lib/chatAuth.ts`, `lib/chatAdmin.ts`), the room rules (`lib/chatAccess.ts`,
  `lib/publicChat.ts`, `lib/chatSidebarGroups.ts`) and the session cache. A change to any of
  those can change what a buyer sees.
- `lib/memberAccess.ts` and `lib/chatAccess.ts` import each other (the front door takes only a type
  from the room rules).

- Every email the app sends goes out through `lib/mail/mailer.ts`, and the Gainers Table, the
  balloons, the stage's stock panel and Desk Strip share one price lookup (`lib/marketQuotes.ts`).
  Both are shared files with no wall: a change to either touches every one of those.
- `lib/members/welcome.ts` re-exports the mailer and the sign-in-link pieces for the member code.
  New code outside the area should import them from the shared files, and the wall makes it.
- Gainers and the club still lean on each other in both directions, now only through public files:
  the club reads Gainers' facts and stored borrow quotes (`lib/chatGainersBorrowDb.ts`), and the
  gainers lookup asks the club which tickers it still needs (`lib/stockClubLookupNeeds.ts`, which
  passes the question on to the club's server code). A change to either of those two calls touches
  both areas.
- `lib/webinarCalendar/ics.ts` is public and holds two things: the shapes of the schedule, and
  plain date and time-zone maths that the club's Monday reminders, Desk Strip and the usage keys
  use for their own dates. The maths would sit better in a shared time file.
- The Calendar of Events leans on the stage's room list (`lib/chatStageLive.ts`), which has no
  wall yet, and `lib/signupRateLimit.ts` is shared by the webinar sign-up and the TV sign-up.
- `lib/chatGainersFacts.ts`, `lib/chatGainersBorrow.ts` and `lib/chatDirectMessages.ts` are public
  and used very widely. They are shapes and labels with no database code, which is the right kind
  of public file, but a change to any of them touches many areas: treat them as shared.

## Known limits

What the wall does not see. None of this is a reason to trust it less for what it does check; it
is what a reviewer still has to look at.

- **It checks imports, not SQL.** A file can read or change a table without importing the area
  that owns it. Today three files outside Membership and Billing read the member tables directly:
  `lib/webinar/sales.ts` and `lib/webinar/adminStats.ts` (Webinar Sign-up; `member_purchases`, `member_people`) and
  `lib/chatStageRemove.ts` (`member_people`). A change to those tables can break them, and the
  wall will not say so.
- **It follows one step.** It looks at each import on its own, not at chains. A file in no area
  that is on an allowed list could re-export what it imports, and any file could then get an
  area's inner code through it without a new entry. Nothing does this today.
- **An allowed crossing is per file.** It allows the whole target file, not the one function named
  in its reason (see "Into Membership and Billing" above).
- **Imports built while running are only checked inside areas.** `import(someVariable)` fails the
  check in an area file; in a file that belongs to no area it is not followed. None exists today.
