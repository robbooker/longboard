# Chat area walls

## In plain English

The chat is one app, but it is built in **areas**: Security checks, Rockwell Journal, Gainers, Booker Stock Club, DMs, TV,
Membership and Billing, Webinar Sign-up, Calendar of Events, Reader, Tasks, the Live Chart, Search, What's New,
Studio and Stage, Phone Notifications, Games, Short Selling News, AI Insights, Runner Risk Watch,
the Helper, Feature Requests, Desk Strip, Polls, News, Clarity, Radio, the Bell and Pop-up Alerts, the Design Vote, the Goal Grid, the Guided Tour, the Juniper Layout, and the Trading Desk. Each area is a group of files that do
one job.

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

Older code that crossed a wall was written down, each crossing with a reason, on an **allowed**
list, and untangled one at a time. That list is empty today: every import between areas goes
through a front door. If a crossing ever has to be allowed again, it goes on the list and under
"To untangle later" at the bottom.

The Trading Desk places real orders, so it has its own, stricter wall (it also limits what the
desk itself may lean on, and what its routes may load). That one is in `scripts/desk-wall/`.

Membership and Billing is where a mistake costs real money, so its front door is one file:
`lib/memberAccess.ts`, which only answers "what has this member bought?". The code that talks to
Stripe, records purchases, refunds and chargebacks, and grants access is private to the area.
Four side windows, each open to named files only. `lib/members/unmatchedPurchases.ts`, for the
watchdog: paid checkouts that matched no product (the Stripe event id and its times, never who
paid), read only. `lib/members/upgradeOffer.ts`, for the chat screen and the line under a club
alert: would the upgrade page offer this member the Inner Circle, read only.
`lib/members/clubPricing.ts`, for what the briefing sells once its $1 price has ended: what the club costs now
and where to join, fixed facts and a time check.
`lib/members/oneTapLinks.ts`, for the club's Monday reminders: a member's one-tap sign-in link and
unsubscribe link for an email.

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

#### Security checks (`security-checks`)

The chat server checks visibility through `lib/securityChecks.ts`. The chat opens the Security checks screen on demand. Its route filters weekly entries before sending them to the browser.

#### Rockwell Journal (`rockwell-journal`)

Only `components/chat/PublicChat.tsx` opens `components/chat/rockwell/Journal.tsx`, on demand. The remaining files in that folder, `lib/rockwell/`, `app/api/chat/rockwell-journal/` and `app/api/cron/rockwell-journal/` stay private. The journal owns the trade calculations, voice review and settlement.

#### Booker Stock Club (`club`, 63 files)

The club's alerts and cards, the club admin panel, the alerts journal, the Monday reminders, the
club apps (Free Willy, The $5,000 Project, Big Trades) and Superstar Shorts.

Lives in: `lib/stockClub*`, `lib/club/`, `lib/chatClub*`, `lib/clubApps*`, `lib/superstarShorts*`,
`lib/freeWilly*`, `components/chat/StockClub*`, `components/chat/clubApps/`,
`components/chat/superstar/`, `app/api/chat/club/`, `app/api/chat/superstar/`,
`app/api/chat/free-willy/`, `app/api/chat/big-trades/`, `lib/bigTrades/`, `app/api/cron/stock-club/`, `app/api/cron/club-postcards/`, `app/api/cron/club-monday-reminders/`,
`app/api/admin/club-monday-reminders/`, `app/api/admin/stock-club-alerts/`, `app/api/club/`,
`app/admin/club-monday-reminders/`, `app/admin/stock-club-alerts/`, `app/chat/superstar/`,
`app/chat/club-journal/`, `app/chat/club-reports/`, `scripts/club/`.

The club and Short Sellers room share scheduling, card shapes and loaders in `lib/postcards/` and
the layout in `components/chat/RoomPostcard.tsx`. The club keeps its stamp colours, menu, facts,
saved postcards and cron. Only picks enter the alerts feed. Short Sellers uses its own room gate,
cache, menu and saved rows. Its rotation starts at 9:45 New York time.

Not in it: joining, paying and member records (`lib/members/`, `components/members/`,
`app/join/`, `app/api/members/`). That is Membership and Billing, below.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/StockClubAdmin.tsx` | The club admin panel | Only `PublicChat.tsx` |
| `components/chat/StockClubJournalLink.tsx` | The Journal link at the top of the club room | Only `room/ChatHeader.tsx` |
| `components/chat/StockClubCard.tsx` | The club alert card and saved postcards | Only `RoomMessageRow.tsx` |
| `components/chat/clubApps/ClubAppPage.tsx` | The club app pages | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/superstar/SuperstarShorts.tsx` | The Superstar Shorts page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `components/chat/clubReports/Research.tsx` | Club research pages | Only `PublicChat.tsx` |
| `lib/club/reports.ts` | Report names and page ids | Only `PublicChat.tsx`, `room/RoomNav.tsx` and `lib/chatLoginPage.ts` |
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

#### Membership and Billing (`billing`, 54 files)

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
- "Does this email have a Rob Booker account?" (`lib/longboardEmail.ts`, one read of `profiles`):
  shared. It asks about a Longboard account, not about anything bought here;
  `lib/members/join.ts` passes it on for the sign-in doors.
- The database rules themselves (`supabase/migrations/`): the check reads code, not SQL.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/memberAccess.ts` | What has this member bought? The entitlement key names (the Inner Circle's among them), the check on a signed-in request, the read of a member's active keys, and the email and key tidy-up helpers. Read only | Anyone (today: the room rules, the chat sign-in, the club apps' gate, the desk's gate, TV and webinar sign-up) |
| `lib/members/unmatchedPurchases.ts` | Paid Stripe checkouts that matched no product: the event id and its times, never who paid. Read only | Only `lib/opsWatchdogServer.ts` |
| `lib/members/clubPricing.ts` | What the club and the Inner Circle cost now, where each is bought, and the line about renewing. Fixed facts and a time check | Only `lib/webinar/secondPaycheckMedia.ts` |
| `lib/members/upgradeOffer.ts` | Would the upgrade page offer this member the Inner Circle (`canSeeUpgradeRow`), and where that page is (`UPGRADE_PATH`). Read only | Only `app/chat/page.tsx` and `app/api/trading-desk/tradezero/alert/route.ts` |
| `lib/members/oneTapLinks.ts` | A member's one-tap sign-in link and one-click unsubscribe link for an email (`issueWelcomeToken`, `supabaseWelcomeStore`, `promoUnsubscribeLinks`). Making a link adds a row to `member_welcome_tokens`: the one public file that writes a member table | Only `lib/club/mondayReminderStore.ts` |

`upgradeOffer.ts` and `oneTapLinks.ts` hold no code of their own: each passes on the named pieces of
a larger file (`lib/members/upgrade.ts`, `lib/members/welcome.ts`) and nothing else, so the payment
links, the purchase reference, the welcome and purchase emails and the checkout sign-in cannot be
reached from outside.

Allowed crossings: none. Nothing outside imports the Stripe webhook, the Stripe client, the Stripe
event handling, the member store, the chargeback rules, Member Management, or the welcome, join
and upgrade code (`app/api/stripe/`, `lib/members/stripeApi.ts`, `stripeEvents.ts`,
`memberStore.ts`, `disputes.ts`, `admin.ts`, `welcome.ts`, `join.ts`, `upgrade.ts`), and none of
them may go on the allowed list: a test keeps that list closed to them.

#### Webinar Sign-up (`webinar`, 52 files)

The briefing webinar that sells the club: its sign-up page and watch page (`/webinar`), the
confirmation, reminder and follow-up emails, unsubscribing, and the registrations, email and sales
numbers admins see.

Lives in: `lib/webinar/`, `components/webinar/`, `app/webinar/`, `app/api/webinar/`,
`app/api/cron/webinar-followups/`, `app/api/cron/webinar-reminders/`,
`app/admin/webinar-registrations/`, `app/api/admin/webinar-registrations/`,
`app/api/admin/webinar/`, `scripts/webinar/`.

Not in it: live webinars in chat rooms (Studio and Stage, below), the schedule of live webinars
(Calendar of Events, below), and the sign-up rate limit (`lib/signupRateLimit.ts`, shared: the TV
sign-up uses it too).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/webinar/emailFrame.ts` | The page frame the briefing emails are built in, the sender name and HTML escaping; text only, no database | Only `lib/tv/subscribe.ts` and `lib/tv/newEpisodeEmail.ts` |
| `lib/webinar/quietHours.ts` | The quiet-hours rule for email (9 PM to 8 AM Eastern); a time check, no database | Only `lib/members/accessReminders.ts` and `scripts/members/access-reminders-dry-run.ts` |
| `lib/webinar/secondPaycheck.ts` | The briefing's dates and whether it has closed; fixed facts and a time check, no database | Only `lib/designVote/flags.ts` |

The first two were cut out of larger files unchanged (`register.ts`, `followupEngine.ts`), which pass
them on, so the webinar code reads them where it always did. The two hour settings behind the
quiet-hours rule stay with the other follow-up settings in `lib/webinar/followups.ts`.

Allowed crossings: none.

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
| `lib/chatTasksAccess.ts` | Who may open Tasks | Only `lib/chatApps.server.ts` |

Allowed crossings: none.

#### Live chart (`live-chart`)

The live chart: who may open it, its bars and studies, and where its prices come from.

Lives in: `lib/liveChart/`, `components/chat/liveChart/`, `app/api/chat/live-chart/`, `app/api/cron/chart-alerts/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/liveChart/LiveChart.tsx` | The chart, as a page, a card and a pane | Only `PublicChat.tsx` and `cardComponents.tsx` |
| `components/chat/liveChart/PriceAlerts.tsx` | Price alerts across chat | Only `PublicChat.tsx`, `QuadChat.tsx` and `SixChat.tsx` |
| `components/chat/liveChart/LiveChart.module.css` | Load alert styles with chat | Only `PublicChat.tsx`, `QuadChat.tsx` and `SixChat.tsx` |
| `lib/liveChart/access.ts` | Who may open the live chart | Only `lib/chatApps.server.ts` |
| `lib/liveChart/link.ts` | Which chart a link asks for | Only `lib/chatLoginPage.ts` and `PublicChat.tsx` |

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

#### Studio and Stage (`studio`, 86 files)

Live video. The stage a room watches a live webinar on (LiveKit), raising a hand and coming on
screen, recordings, who watched, the Studio the host broadcasts from and its watch page, the
pop-out host panel, the Live video card, and the host's connection test. One area, not two: the
stage and the Studio use each other's files in both directions.

Lives in: `lib/chatStage*`, `lib/chatHostPanel*`, `lib/studio.ts`, `lib/studioCard.ts`,
`lib/studioChange.ts`, `lib/studioServer.ts`, `lib/studioWatch.ts`, `lib/hostTest*`,
`components/chat/stage/`, `components/chat/studio/`, `components/chat/hostTest/`,
`components/chat/StageWatchLive.tsx`, `components/chat/hooks/useStage*`,
`components/chat/cards/StudioCardVideo.tsx`, `components/chat/cards/LiveVideoCard*`,
`components/chat/popout/HostPanel*`, `app/api/chat/stage/`, `app/api/chat/studio/`,
`app/api/chat/host-test/`, `app/chat/studio/`, `app/chat/host-panel/`, `app/chat/host-test/`.

Not in it: `lib/studioGainersMini.ts` (Gainers), the Go live list and its alerts
(`lib/chatGoLiveAlerts*`, `components/chat/GoLiveAlerts.tsx`, `components/chat/room/GoLiveNav.tsx`),
whether Public Webinar chat is open (`lib/chatPublicWebinarLive.ts`, a room rule), the pop-out
chat window (`components/chat/popout/ChatOnly*`), polls, and recordings that are plain room posts
(`lib/chatRecordingVideos.ts`).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/stage/StageMode.tsx` | The stage: live video with the room's chat beside it | Only `PublicChat.tsx` |
| `components/chat/stage/StagePhone.tsx` | The stage on a phone | Only `PublicChat.tsx` |
| `components/chat/hooks/useStagePhone.ts` | Should this screen show the phone stage? | Only `PublicChat.tsx` |
| `components/chat/hooks/useStageStatus.ts` | A room's live-video state, kept up to date | Only `PublicChat.tsx` and `popout/ChatOnlyWindow.tsx` |
| `components/chat/hooks/useStageLiveRooms.ts` | Which rooms are live right now | Only `QuadChat.tsx` and `SixChat.tsx` |
| `components/chat/StageWatchLive.tsx` | The Watch live button | Only `room/ChatHeader.tsx`, `QuadChat.tsx` and `SixChat.tsx` |
| `components/chat/popout/HostPanelPopoutButton.tsx` | The button that opens the pop-out host panel | Only `room/ChatHeader.tsx` |
| `components/chat/cards/LiveVideoCard.tsx` | The Live video card | Only `cards/cardComponents.tsx` and `QuadChat.tsx` |
| `components/chat/stage/StageRecordingControl.tsx` | The recording controls on a live notice | Only `RoomMessageRow.tsx` |
| `components/chat/stage/StageWhoWatchedNotice.tsx` | The who-watched line on a finished broadcast | Only `RoomMessageRow.tsx` |
| `lib/chatStageRecording.ts` | The shape of a broadcast's recording and its labels; no database | Only `RoomMessageRow.tsx` |
| `lib/chatStageLive.ts` | A room's live-video state, which rooms have a stage, the stage's window event; no imports, no database | Anyone (today: 13 files: the chat screen, the header, the Go live list, Calendar of Events, the Helper) |
| `lib/chatStageNotice.ts` | The words of the "live now" notice and how the chat recognises it; no imports, no database | Anyone (today: 9 files: the message row, the bell, replies, search, toasts, the tab count) |
| `lib/chatStageWindow.ts` | The Watch live link (the stage in its own tab); no database | Anyone (today: the bell, the message body, toasts, the Go live alerts) |
| `lib/chatStageVideo.ts` | A room's live-video settings (`stageVideoConfig`) | Anyone (today: the five chat pages, the card options) |
| `lib/chatStageMode.ts` | May this member open a room's stage? (`stageModeAllowed`) | Only `app/chat/page.tsx` |
| `lib/studioServer.ts` | Is the Studio live, and may this member host or watch it? | Only `app/chat/page.tsx` |
| `lib/chatStageNotify.ts` | The phone notification for a "live now" notice | Only `lib/chatPush.ts` |
| `lib/chatStageRecordingServer.ts` | Adds each broadcast's recording to room history when it is read | Only `app/api/chat/route.ts` |
| `lib/chatStageRemove.ts` | Takes a member off every live stage when their access is removed | Anyone (today: five admin routes, the ShortScout unlink route) |

Twenty public files is a lot. Sixteen are named for their one to three importers; the four open
ones are shapes, words and settings that the whole chat reads. Allowed crossings: none.

#### Phone Notifications (`push`, 13 files)

Push notifications: turning them on for a device, the settings and the "notifications are off"
prompt, the queue of pushes and the cron that sends them, and the setup scripts.

Lives in: `lib/chatPush*`, `components/chat/ChatPush*`, `components/chat/usePushPrompt.ts`,
`app/api/chat/push/`, `app/api/cron/chat-push/`, `scripts/chat-push-setup.mjs`,
`scripts/test-chat-push-migration.mjs`.

Not in it: the bell and its list, the pop-up alerts and each room's notify choice (all three are the
Bell and Pop-up Alerts area, below), notification sounds, and the older Longboard site's OneSignal
alerts (`lib/notifications/`).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatPushSettings.tsx` | The notification settings panel | Only `PublicChat.tsx` and `ChatHelperMultiView.tsx` |
| `components/chat/ChatPushPrompt.tsx` | The "notifications are off" prompt on a phone | Only `PublicChat.tsx` and `room/ChatHeader.tsx` |
| `components/chat/usePushPrompt.ts` | Whether to show the "notifications are off" icon | Only `room/ChatHeader.tsx` |
| `lib/chatPushBrowser.ts` | This device's push state in the browser; no database | Only `room/ChatHeader.tsx` and `ShortScoutProfileSwitch.tsx` |
| `lib/chatPush.ts` | Queues a push for a new message, DM, poll or club alert | Anyone (today: the routes that post, the club's cron and report hook, two scripts) |

Allowed crossings: none.

#### Games (`games`, 25 files)

The Games library and its games (Backgammon, Blocks), the weekly Crossword, and who may open them.

Lives in: `lib/games/`, `lib/crossword*`, `components/chat/games/`, `components/chat/crossword/`,
`app/chat/games/`, `app/api/chat/crossword/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/crossword/CrosswordApp.tsx` | The Crossword page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `lib/crosswordAccess.ts` | Who may open the Crossword (`canUseCrossword`) | Only `lib/chatApps.server.ts`, `lib/superstarShortsAccess.ts` and `lib/tv/server.ts` |

Allowed crossings: none.

#### Short Selling News (`ssnews`, 12 files)

The Short Selling News reports: the report pages, reading a report out of a post, who may open
them, and the bot that posts them.

Lives in: `lib/shortSellingNews/`, `lib/fonts/shortSellingNewsFonts.ts`,
`components/chat/ShortSellingReportLink*`, `app/chat/short-selling-news/`,
`scripts/chat-bots/*short-selling-news*`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ShortSellingReportLink.tsx` | The report link under a post, with its copy-the-stocks button | Only `RoomMessageRow.tsx` |
| `lib/shortSellingNews/parse.ts` | The shape of a report and how to read one out of a post; no database | Only `RoomMessageRow.tsx`, `room/RoomMessageList.tsx` and `lib/deskStrip.ts` |
| `lib/shortSellingNews/load.ts` | The read of the latest reports; read only | Only `lib/deskStripServer.ts` |

Allowed crossings: none.

#### AI Insights (`insights`, 8 files)

The AI Insights room: the daily write-up, the answers to members' replies, and the cron and admin
route that run them.

Lives in: `lib/chatAiInsights*`, `app/api/admin/ai-insights/`, `app/api/cron/ai-insights/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/chatAiInsightsText.ts` | AI Insights wording: the bot's name, the room's path, the note's link, the chat site's address (`aiInsightsOrigin`); no database | Anyone (today: the message body, replies, the header, the two routes that post, the stage notifier) |
| `lib/chatAiInsightsAnswers.ts` | The one call made after a member's reply in AI Insights is saved | Only `app/api/chat/route.ts` |

Allowed crossings: none.

#### Runner Risk Watch (`runner`, 8 files)

Runner Risk Watch: the report pages, the admin page, and the routes behind them.

Lives in: `lib/chatRunnerWatch*`, `components/runner-watch/`, `app/runner-watch/`,
`app/admin/runner-watch/`, `app/api/admin/runner-watch/`, `app/api/chat/runner-watch/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/chatRunnerWatchText.ts` | Runner Risk Watch wording and link handling for a post; no database | Only `ChatMessageBody.tsx` |

Allowed crossings: none.

#### Helper (`helper`, 12 files)

Booker Bot, the "?" helper: its panel in the single chat and in the Dual, Quad and Six views, the
actions it can take, who may use it, and the route and model behind its answers.

Lives in: `lib/chatHelper*`, `components/chat/ChatHelper*`, `components/chat/MultiViewHelp.tsx`,
`app/api/chat/helper/`.

Not in it: the pop-up alerts the helper can switch on and off (the Bell and Pop-up Alerts area; the
helper uses its public switches file, `lib/chatToastsSwitches.ts`), and
the schedule it answers webinar questions from (Calendar of Events; it reads that area's public files).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatHelper.tsx` | The helper's panel | Only `PublicChat.tsx` |
| `components/chat/MultiViewHelp.tsx` | The "?" in the toolbar of the Dual, Quad and Six views | Only `QuadChat.tsx` and `SixChat.tsx` |
| `lib/chatHelperActions.ts` | The shape of what the chat screen hands the helper for its actions (a type only) | Only `PublicChat.tsx` |
| `lib/chatHelperAudience.ts` | Who may use the helper; reads two settings, no database | Only the four chat pages (`app/chat/page.tsx`, `dual`, `quad`, `six`) |

Allowed crossings: none.

#### Feature Requests (`features`, 12 files)

The private feature request channel (`/chat/features`): requests, their discussion and approval,
its notifications and the sound a new one makes, and the queue script the desktop worker reads.

Lives in: `lib/chatFeature*`, `lib/chatReads/features.ts`, `components/chat/Feature*`,
`components/chat/hooks/useNotificationSound.ts`, `lib/notificationSound.ts`,
`app/api/chat/features/`, `app/chat/features/`, `scripts/chat-feature-queue.mjs`.

Not in it: the bell that shows its notifications (`ChatActivityBell.tsx`, the Bell and Pop-up
Alerts area), and the count of which chat features members use (`lib/chatUsage*`, a different job
with a similar name).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/chatFeatures.ts` | Is this member in the channel? (`featureAccess`) | Only `lib/chatBootstrap.ts` and `app/api/chat/updates/route.ts` |
| `lib/chatReads/features.ts` | The read of a member's feature request notifications | Only `app/api/chat/updates/route.ts` |
| `components/chat/FeatureNotifications.tsx` | The feature request notifications shown in the bell | Only `ChatActivityBell.tsx` |

The notification sound (`lib/notificationSound.ts`, `hooks/useNotificationSound.ts`) is used by the
feature request notifications and nothing else, so it lives here; that took one file
(`lib/chatFeatureNotifications.ts`) off the public list.

Allowed crossings: none.

#### Desk Strip (`deskstrip`, 5 files)

Desk Strip, the owner's one-row dashboard (`/chat/desk-strip`): its page, its row, the shaping of
what it shows and the route that reads it.

Lives in: `lib/deskStrip*`, `components/chat/deskStrip/`, `app/api/chat/desk-strip/`,
`app/chat/desk-strip/`.

Public files: none. Nothing outside imports it. Allowed crossings: none. It reads a lot from other
areas, always through their public files (Gainers, Calendar of Events, Short Selling News) and,
for the desk snapshot, through the crossings the Trading Desk's own wall lists.

#### Polls (`polls`, 5 files)

Polls in rooms: making a poll, the poll card and voting, closing a poll, the route behind them, and
the rules for what a reader may see of the votes.

Lives in: `lib/chatPolls*`, `components/chat/ChatPoll*`, `app/api/chat/polls/`.

Not in it: the host's poll list in the pop-out host panel and the stage's poll route
(`components/chat/popout/HostPanelPolls.tsx`, `app/api/chat/stage/polls/`, both Studio and Stage;
they use the public files below), the poll's live event name (`lib/chatRealtimeChannels.ts`, shared)
and the phone notification for a new poll (Phone Notifications).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatPoll.tsx` | The poll card, the make-a-poll box and the provider that keeps a screen's polls up to date | Only `PublicChat.tsx`, `RoomMessageRow.tsx`, `ChatReplyPanel.tsx`, `room/RoomComposer.tsx`, `popout/HostPanelPolls.tsx`, `popout/HostPanelWindow.tsx` and `studio/StudioHostClient.tsx` |
| `lib/chatPollsText.ts` | The words a poll post starts with and how the chat recognises one (`isPollBody`); no imports, no database | Anyone (today: the message row, the message menu, the reply panel, the host panel) |
| `lib/chatPollsHost.ts` | The poll as the host may see it (`shapeHostPoll`) and its two shapes | Only `app/api/chat/stage/polls/route.ts` and `popout/HostPanelPolls.tsx` |

`chatPollsText.ts` was cut out of `lib/chatPolls.ts` unchanged, and `chatPollsHost.ts` holds no code
of its own: it passes on three names. So the poll rules themselves (`lib/chatPolls.ts`: what makes a
valid poll, what a reader may see, how a tap changes a vote) and the route are private.

Allowed crossings: none.

#### News (`news`, 6 files)

The News Feed: the page of today's gainers' press releases and market headlines, the route that
builds it, the rules for merging and labelling headlines, and the Polygon and FMP headline readers
with their caches.

Lives in: `lib/chatNews*`, `components/chat/ChatNewsFeed*`, `app/api/chat/news/`.

Not in it: the news line under a gainers alert and a stock's press-release list in the Gainers
Table (`lib/chatGainersAlertNews.ts`, `lib/chatGainersRowNews.ts`, Gainers), the Producer's morning
feed (`lib/producerFeed.ts`, `app/api/producer/`, shared), Short Selling News (its own area), and
the older Longboard dashboard's news (`app/api/command/news/`).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatNewsFeed.tsx` | The News Feed page | Only `PublicChat.tsx` and `cards/cardComponents.tsx` |
| `lib/chatNews.ts` | The shape of a headline and of a Polygon and an FMP article; plain headline maths; no database, no network | Only `lib/producerFeed.ts`, `lib/chatGainersRowNews.ts` and `lib/gainersLookupServerNews.ts` |
| `lib/chatNewsReaders.ts` | The two cached reads of market headlines the Producer's morning run borrows (`readFmpNews`, `cachedNews`) | Only `app/api/producer/morning/route.ts` |

`chatNewsReaders.ts` holds no code of its own: it passes on two names. The readers' caches, time
limits and test resets (`lib/chatNewsFmp.ts`, `lib/chatNewsPolygon.ts`) and the route are private.

Allowed crossings: none.

#### Clarity (`clarity`, 10 files)

Clarity, "Make clearer" in the Liz and Rob DM: the review of a draft before it is sent, dictation,
the "My original" note, which DM it is offered in, the routes and the model call behind it, and the
saved originals.

Lives in: `lib/clarity/`, `components/chat/Clarity*`, `components/chat/hooks/useClarity.ts`,
`app/api/chat/clarity/`.

Not in it: the DM screen and its composer (DMs), the "Dictate" and "Make clearer" rows of the
composer's + menu (the DM screen builds its own menu and calls Clarity's hook), and the shape of the
original that rides along with a sent DM (`lib/chatPendingMessages.ts`, shared).

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ClarityComposer.tsx` | Clarity as the DM screen uses it: the hook, the tools above the composer and the "My original" note | Only `DirectInbox.tsx` |
| `lib/clarity/drafts.ts` | The one call made after a reviewed DM is sent: saves what the sender first wrote | Only `app/api/chat/inbox/route.ts` |

Allowed crossings: none.

#### Radio (`radio`, 8 files)

Trader Radio in the Gainers room: the play and pause control, the page's one player and its
listening rules, who may listen, and the routes for the listening key, the shared playout and the
clips.

Lives in: `lib/chatRadio*`, `components/chat/ChatRadio*`, `components/chat/room/useChatRadio.ts`,
`app/api/chat/radio/`.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatRadio.tsx` | The Trader Radio control, and the "Trader Radio playing" marker outside the Gainers room | Only `room/ChatHeader.tsx`, `QuadChat.tsx` and `SixChat.tsx` |

Allowed crossings: none.

#### Bell and Pop-up Alerts (`bell`, 15 files)

The notification bell and what feeds it: the one read of a member's mentions, replies, reactions,
unread DMs and unread counts, marking them read as they come on screen, the pop-up alerts (toasts)
and their on and off switches, and each room's notify choice.

Lives in: `lib/chatActivity*`, `lib/chatReads/activity.ts`, `lib/chatBellCounters.ts`,
`lib/chatToasts*`, `lib/chatRoomNotify*`, `lib/chatNotificationOrder.ts`,
`lib/chatVisibleNotifications.ts`, `components/chat/ChatActivity*`, `components/chat/ChatToasts*`,
`components/chat/RoomNotifyChoice*`, `components/chat/hooks/useChatActivity.ts`,
`components/chat/hooks/useVisibleChatNotifications.ts`, `app/api/chat/activity/`.

Not in it: phone notifications (their own area), the feature request notifications the bell lists
and their sound (Feature Requests), the unread DMs button and the DM sound (DMs), the count in the
browser tab's title (`ChatTabCount.tsx`, `lib/chatTabCount.ts`, `lib/chatHiddenBell.ts`) and the Go
live alerts (`GoLiveAlerts.tsx`, `lib/chatGoLiveAlerts*`). The last two are shared and read the bell
through the public files below.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/ChatActivityBell.tsx` | The bell and its list; the four calls that open what a notification points at | Only `room/ChatHeader.tsx`, `SixChat.tsx` and `PublicChat.tsx` |
| `components/chat/ChatActivityContext.tsx` | The page's one shared read of the bell: the provider and the hook that hands out the unread counts | Anyone (today: 9 files: the three chat screens, the sidebar, pins, the tab title, the Go live alerts, the helper, the app frame) |
| `components/chat/ChatToasts.tsx` | The pop-up alerts | Only `PublicChat.tsx` |
| `components/chat/RoomNotifyChoice.tsx` | A room's notify choice | Only `room/ChatHeader.tsx` and `room/PhoneInfoSheet.tsx` |
| `components/chat/hooks/useVisibleChatNotifications.ts` | Marks notifications read as their messages come on screen | Only `PublicChat.tsx`, `ChatReplyPanel.tsx` and `DirectInbox.tsx` |
| `lib/chatActivity.ts` | The shape of what the bell reads and its empty value; no database | Only `room/ChatHeader.tsx`, `ChatTabCount.tsx`, `GoLiveAlerts.tsx` and `lib/chatTabCount.ts` |
| `lib/chatRoomNotify.ts` | A room's notify level and the badge count that follows from it; no database | Only `PublicChat.tsx`, `ChatPins.tsx` and `room/RoomNav.tsx` |
| `lib/chatToastsSwitches.ts` | The pop-up alert switches: the kinds, reading and saving a member's choices, the club admin's own-alert event | Anyone (today: 8 files: the helper, the chat screen, the Go live alerts, the club admin panel) |
| `lib/chatReads/activity.ts` | The bell's read, and the call that drops a remembered read | Only `app/api/chat/updates/route.ts` and `app/api/chat/inbox/route.ts` |

Nine public files of fifteen is a lot: the bell is read all over the chat. Seven are named for their
one to four importers. `chatToastsSwitches.ts` holds no code of its own: it passes on five names, so
the pop-up alert rules (`lib/chatToasts.ts`: which alert pops up when, what has been seen) are
private, as are the bell's route, its hook, the counters, and the order and read-marking rules.

Allowed crossings: none.

#### Design Vote (`designvote`, 34 files)

The public design vote at `/design-vote`: the blind knockout between designs, the voter cookie, the
saved picks, the finished page (favourites, every design, how everyone voted, one optional
question), the optional prize draw entry and its rules page, and the admin results, CSV file and
draw at `/chat/design-vote/results`.

Lives in: `lib/designVote/`, `components/designVote/`, `content/designVote*`, `app/design-vote/`,
`app/api/design-vote/`, `app/chat/design-vote/`, `app/api/chat/design-vote/`.

Public files: none. Nothing outside imports it, and nothing should: `content/designVote.ts` holds
the designs' code names, and the vote is blind until a voter has finished. Inside the area no
browser component (`components/designVote/`) may import the content file either;
`lib/__tests__/designVoteBlind.test.ts` checks that. Allowed crossings: none. It uses shared code
only (the chat sign-in check, the admin check, the service client, the two rate limiters).

#### Goal Grid (`goalgrid`, 15 files)

The Goal Grid page (`/chat/goal-grid`): a member's own 9x9 goal grid (one goal, eight areas, eight
actions for each), saving it as they type, who may open it, and the Tips an AI model writes about
it (the one call to Google's Gemini API, its limits and the check on what comes back).

Lives in: `lib/goalGrid/`, `components/chat/goalGrid/`, `app/chat/goal-grid/`,
`app/api/chat/goal-grid/`.

Not in it: the chat look it follows (`components/chat/room/useChatTheme.ts` and the page tokens in
`PublicChat.module.css`, shared), and the links to it: the "Goal Grid" row in the sidebar's Apps
section, the quick switcher item and the Helper's `open_page` page are the chat's own
(`GOAL_GRID_ROW` in `lib/chatApps.ts`). They are plain links to the page's address, so none of the
page's code is in the chat screen's bundle.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `lib/goalGrid/access.ts` | Who may open the Goal Grid (`canUseGoalGrid`) | Only `app/chat/page.tsx`, to show or hide the link |

Allowed crossings: none.

#### Guided Tour (`tour`, 6 code files)

The tour owns the steps, dialog, launcher, eligibility rules and save route. The shared chat
controls mark their own targets with `data-tour`. The dialog loads its styles when it opens.

| Public file | What it offers | Who may use it |
| --- | --- | --- |
| `components/chat/tour/useTour.ts` | Session and launch controls | PublicChat, ChatHeader and FindBox |
| `components/chat/tour/ChatTour.tsx` | The tour dialog | PublicChat |
| `lib/chatTour.ts` | Whether to offer a tour with the saved look | The theme route |

#### Juniper Layout (`juniper`, 5 files)

The layout of the Juniper look: the bar across the top, the row of rooms, and the column with what
is on air and the top gainers. It loads only while Juniper is the member's look.

Lives in: `components/chat/juniper/`.

Not in it: Juniper's colours and the styles of the messages, the cards and the message box, which
sit with the other looks in the shared style sheets.

| Public file | What it offers | Who may import it |
| --- | --- | --- |
| `components/chat/juniper/layout.ts` | When the layout is shown, and which pieces fit | Anyone (today: the chat screen, the sidebar) |
| `components/chat/juniper/lazy.ts` | The pieces themselves, loaded when Juniper is on, and their style sheet | Anyone (today: the chat screen, the top bar, Quad, Six) |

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
`whatsnew`, `studio`, `push`, `games`, `ssnews`, `insights`, `runner`, `helper`, `features`,
`deskstrip`, `polls`, `news`, `clarity`, `radio`, `bell`, `designvote`, `goalgrid`, `tour`, `desk`.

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

### Into Membership and Billing (0)

None left. The mailer and the plain parts of a sign-in link moved to shared files
(`lib/mail/mailer.ts`, `lib/signInLinks.ts`), which took 14 crossings off this list. The last five
went like this, with no change to what any of the code does:

- The Inner Circle entitlement's name (`INNER_CIRCLE_ENTITLEMENT`) is named in the front door,
  `lib/memberAccess.ts`, beside the other keys. The desk's access rule reads it there;
  `lib/members/upgrade.ts` passes it on.
- "Would the upgrade page offer this member the Inner Circle?" is a public file,
  `lib/members/upgradeOffer.ts`, for the two files that ask: the chat screen (the Upgrade row in
  Apps) and the alert-trade route (the line under a club alert).
- "Does this email have a Rob Booker account?" (`isLongboardEmail`) moved unchanged to a shared
  file, `lib/longboardEmail.ts`. The club's Monday reminders import it there;
  `lib/members/join.ts` passes it on.
- The Monday reminders' one-tap sign-in link and unsubscribe link come through a public file,
  `lib/members/oneTapLinks.ts`, open to `lib/club/mondayReminderStore.ts` alone. The token store
  stays in `lib/members/welcome.ts`, behind the wall.

### Into Webinar Sign-up (0)

None left. The sign-up rate limit moved to a shared file (`lib/signupRateLimit.ts`). The email
frame TV's two emails use was cut out of `lib/webinar/register.ts` into `lib/webinar/emailFrame.ts`,
and the quiet-hours rule the member access reminders use was cut out of
`lib/webinar/followupEngine.ts` into `lib/webinar/quietHours.ts`. Both are public files now, each
open only to the files that used them, and neither holds database or sending code: the
registration store and the follow-up sender are no longer reachable from outside.

### Into Calendar of Events, Reader, Tasks, Search and What's New (0)

None.

### Into Studio and Stage, Phone Notifications, Games, Short Selling News, AI Insights and Runner Risk Watch (0)

None. One import was untangled on the way in: the stage notifier took the chat site's address
(`aiInsightsOrigin`) from AI Insights' server file; the function moved unchanged to the area's
public wording file (`lib/chatAiInsightsText.ts`), and the server file passes it on.

### Into the Helper, Feature Requests and Desk Strip (0)

None. Nothing had to move: every import from outside already went to a file that makes a sensible
front door.

### Into Polls (0)

None. Two of Polls' three files were imported by seven files across the chat and the stage, so a
wall would have been all front door. Two small files fixed that: the wording the chat uses to
recognise a poll post moved unchanged to `lib/chatPollsText.ts`, and the stage's poll route and host
panel take the host's view of a poll through `lib/chatPollsHost.ts`. `lib/chatPolls.ts` is private now.

### Into News (0)

None. The question was where the Polygon and FMP headline readers belong, since the Producer's
morning run uses them too. They stay with News, which owns their caches; the morning run takes its
two reads through `lib/chatNewsReaders.ts`, open to that one route. The headline shapes and maths
(`lib/chatNews.ts`, no database or network code) are public for the three files that use them.

### Into Clarity (0)

None. The DM screen used to draw Clarity's tools row itself, with Clarity's own stylesheet, and
imported four Clarity files. The row, the error line and the review panel are one Clarity component
now (`ClarityComposerTools` in `components/chat/ClarityComposer.tsx`), which draws exactly what the
DM screen drew; that file also passes on the hook and the "My original" note, so it is the DM
screen's one way in. Clarity had no browser test; `chat-clarity` was written with the wall.

### Into Radio (0)

None, and nothing had to move: the control was already the one file anything outside imports. What
it lacked was a browser test, which every area must have; `chat-radio` was written with the wall.

### Into the Bell and Pop-up Alerts (0)

None. Eight files across the helper, the club and the chat imported the whole pop-up alert file
(`lib/chatToasts.ts`) for a switch name or a save call; they use `lib/chatToastsSwitches.ts` now,
which passes on five names. `lib/chatBellCounters.ts` was only ever used by the bell and is inside.
The notification sound turned out to belong to Feature Requests and went there.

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
- `lib/members/oneTapLinks.ts` hands the Monday reminders the whole welcome store
  (`supabaseWelcomeStore`), though they only make sign-in tokens with it. One call that takes a
  member and returns a token would be a narrower door; it means new code in the billing area, so
  it was left as a decision.
- The Inner Circle key is spelled out twice: `INNER_CIRCLE_ENTITLEMENT` in `lib/memberAccess.ts`
  and again in `lib/clubAppsAccess.ts` (the club apps' gate). The second could read the first.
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
- The Calendar of Events leans on the stage's room list (`lib/chatStageLive.ts`, a public file of
  Studio and Stage), and `lib/signupRateLimit.ts` is shared by the webinar sign-up and the TV sign-up.
- Studio and Stage has twenty public files. `lib/chatStageLive.ts`, `lib/chatStageNotice.ts`,
  `lib/chatStageWindow.ts` and `lib/chatStageVideo.ts` are read all over the chat: treat them as
  shared. `lib/chatStageVideo.ts` and `lib/studioServer.ts` hold more than their outside callers use
  (who may host, token minting); smaller public files for the page-load questions would be better.
- Phone Notifications leans on Studio and Stage through a public file: the push sender builds the
  "live now" push with `lib/chatStageNotify.ts`.
- `lib/crosswordAccess.ts` (Games) answers "is this a full member, not a public-only account or a
  bot?" for Superstar Shorts and TV as well as the Crossword. A shared, plainly named gate would
  say so.
- The Bell and Pop-up Alerts area has nine public files of fifteen. `ChatActivityContext.tsx` and
  `lib/chatToastsSwitches.ts` are read all over the chat: treat them as shared. The Go live alerts
  and the tab title's count sit outside it and lean on four of its public files; if either grows,
  consider moving it in.
- `lib/chatGainersFacts.ts`, `lib/chatGainersBorrow.ts` and `lib/chatDirectMessages.ts` are public
  and used very widely. They are shapes and labels with no database code, which is the right kind
  of public file, but a change to any of them touches many areas: treat them as shared.

## Known limits

What the wall does not see. None of this is a reason to trust it less for what it does check; it
is what a reviewer still has to look at.

- **It checks imports, not SQL.** A file can read or change a table without importing the area
  that owns it. Today three files outside Membership and Billing read the member tables directly:
  `lib/webinar/sales.ts` and `lib/webinar/adminStats.ts` (Webinar Sign-up; `member_purchases`, `member_people`) and
  `lib/chatStageRemove.ts` (Studio and Stage; `member_people`). A change to those tables can break them, and the
  wall will not say so.
- **It follows one step.** It looks at each import on its own, not at chains. A file in no area
  that is on an allowed list could re-export what it imports, and any file could then get an
  area's inner code through it without a new entry. Nothing does this today.
- **An allowed crossing is per file.** It allows the whole target file, not the one function named
  in its reason. None is allowed today.
- **Imports built while running are only checked inside areas.** `import(someVariable)` fails the
  check in an area file; in a file that belongs to no area it is not followed. None exists today.
