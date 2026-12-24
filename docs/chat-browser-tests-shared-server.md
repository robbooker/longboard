# Chat browser tests: can tests share a dev server?

Looked at on 2026-12-24. Short answer: **not safely today**, and the gain is smaller than it looks.
Nothing about how the tests run was changed. This note records what was measured so the question
does not have to be worked out again.

## The idea

`scripts/tests/run-browser-tests.mjs` starts a fresh fixture (a synthetic database) and a fresh Next
dev server for every test. The idea was an opt-in manifest flag (`server: 'shared:<group>'`): tests
with the same server settings, on the same shard, keep one warm dev server while each still gets
its own fixture.

## How much there is to save

From the results of two green pull request runs (51658895927 and 51655083121; `setupParts` in each
shard's `results.json`), averaged:

| | Tests | Seconds a run |
| --- | --- | --- |
| All tests | 262 | about 15,200 |
| Tests with no server at all (`fixture: 'none'`) | 46 | nothing to save |
| Tests with a server | 216 | |
| Their fixture start (stays: every test keeps its own fixture) | | 826 (13.8 min) |
| Their dev server start and route compile, after the fixture is up | | 2,804 (46.7 min) |

So of the 59 minutes of set-up, 14 are the fixture and stay whatever is done. The other 47 are the
dev server, about 12 s a test, and a shared server saves them only for a test that is not the
first of its group on its shard.

Groups (same presets, same preload, same pinned clock, same `sharedEnv`):

| Group | Tests | Server seconds a run |
| --- | --- | --- |
| No presets, no preload, no clock ("default") | 108 | 1,304 |
| `attachments` | 12 | 142 |
| gainer balloons (preload, clock 09:00) | 9 | 178 |
| `sidebarFolded` | 6 | 66 |
| Eleven groups of 2 to 4 tests | 28 | 363 |
| 53 tests whose settings no other test has | 53 | 734 (cannot be shared) |

- **Default group, today's shards:** its 108 tests fell on 29 and 34 shards in the two runs, so 74
  to 78 tests were not the first on their shard. At about 12 s each: **about 15 runner minutes of
  265 (6%)**. That is a projection, not a measurement.
- **Every group, with shards rearranged to keep groups together:** at most about 25 runner minutes
  (9%). Also a projection. The groups with a pinned clock (17 tests) would need more thought: the
  clock keeps ticking on a kept server.
- **Measured on this desktop** (12 default-group tests that use the common fixture, one at a time,
  compile cache warm): 179 and 193 s the usual way, 140 s on one kept server. Set-up went from 6.6
  to 7.4 s a test to 3.1 s; the tests themselves took the same time (100 to 104 s). All 12 passed
  on the kept server. That says the saving is real; it does not say sharing is safe (below).

## Why it is not safe

The app's server code keeps things in memory between requests, and the tests' fixtures all use the
same made-up people and rooms. A kept server therefore answers the next test from what it learned
from the last test's database. Examples (there are about forty such places under `lib/` and
`app/api/chat/`):

- `lib/chatRoomMemberLookup.ts`: each account's member count for a room, kept 60 s.
- `lib/chatRoomRoster.ts`: a room's roster, kept 60 s, keyed by the room alone.
- `lib/chatReads/activity.ts`: the bell's answer, kept 10 s, plus "this column is missing" memos.
- `lib/chatGoLiveAlertsServer.ts`, `lib/chatRadioAccess.ts`, `lib/chatHelperWebinars.ts`,
  `lib/superstarShortsServer.ts`: who is live, the radio's state, the webinar schedule.
- `lib/chatMembers.ts`, `lib/chatReads/counts.ts`, `app/api/chat/timings/route.ts`,
  `app/api/chat/usage/route.ts`: "this table or column is missing" remembered for a while, which a
  fixture with an older set of migrations would leave behind for the next test.
- Rate limits (`lib/chatAgentMentions.ts`, `lib/chatMemberLocation.ts`,
  `app/api/chat/clarity/transform/route.ts`).

**Shown, not just read:** `node scripts/tests/shared-server-state-check.mjs` keeps one dev server
while the fixture behind it is replaced by one with a fourth person, and asks how many members the
Social room has. Three runs of three: fixture A 4, fixture B on the kept server **4** (wrong), fixture
B on a fresh server 5.

**And it depends on order.** The Next dev server throws its modules' memory away whenever it
compiles a route for the first time. In one earlier run of that script the answer did *not* carry
over (4, 5, 5), because `/api/chat/timings`, which one page load in five asks for at random, was
compiled for the first time between the two questions. So on a kept server, whether a test sees the
last test's leftovers depends on which tests ran before it and on chance. That is the kind of
failure that passes three shuffled runs and then fails once a week, or lets a wrong answer pass.

There is no clean way to empty that memory from `scripts/tests` alone. Clearing Node's module cache
from a preload would lean on Next's internals and would leave timers and half-finished requests of
the old modules running against the next test's fixture.

## What would make it safe

An app change, not a test-runner change:

1. A reset the server offers in a test build only: every module that keeps something in memory
   registers how to empty it, one test-only route calls them all, and the runner calls it between
   tests and waits for requests in flight to end.
2. A unit test or lint rule that fails when a module under `lib/` or `app/api/` keeps state without
   registering it, so the list cannot go stale.
3. The check above (`shared-server-state-check.mjs`) turned into a test that must report 4, 5, 5 with
   the reset in place.
4. Then the manifest flag, a first group, and each converted test run shared and shuffled.

That is roughly forty files of app code for about 6% of the runner minutes (9% at the very best).
The first three items of the "faster checks" list (more runners, timing runs outside the working
day, re-running only failed shards) give more for less risk.
