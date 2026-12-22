# Longboard — Working Conventions for Claude Code

This file is read automatically by Claude Code at the start of every session.
Both Rob's and Garth's CC sessions should follow these rules.

## Branch and PR discipline

- Do not commit directly to `main`. Always work on a feature branch.
- After making commits, push to the feature branch and open a PR.
  Do not push to `main`.
- The repo owner reviews the Vercel preview URL before merging.

## Protected styling surfaces — DO NOT MODIFY without explicit instruction

The following files are shared across multiple pages and have an
established editorial identity. Do NOT modify them unless the user
explicitly names the file in their instructions. If a task seems to
require touching one of these, stop and ask first.

- `app/globals.css` — site-wide CSS variables, color palette, font stack
- `app/layout.tsx` — root font imports, theme init script
- `app/learn/essay-styles.css` — essay editorial typography (Fraunces, Source Serif 4)
- `app/learn/daily.css` — daily research page
- `tailwind.config.ts` — shared design tokens

When building or modifying a feature surface (e.g. Command Center,
dashboards, a new section), scope all styling to a class on that surface
(e.g. `.command-page`, `.alpaca-page`). Define any new CSS variables
locally under that scope, NOT in `globals.css`.

If a feature genuinely needs a new global token, propose it in the PR
description and wait for approval before adding it to `globals.css`.

## Fonts — do not change without permission

- Site default is IBM Plex Mono, imported in `app/layout.tsx`. Do not remove it.
- Essays use Fraunces + Source Serif 4 + JetBrains Mono, imported in
  `app/learn/essay-styles.css`. Do not change them.
- Command Center uses Helvetica Neue / Georgia / Courier New, scoped under
  `.command-page` in `app/command/command.css`.

## Commit and push pattern

- Commit each logical change separately for clean rollback (live trading surface).
- Single-line TypeScript generics only — multi-line `Promise<\n | A \n | B \n>`
  shapes get corrupted by zsh bracketed-paste.
- Don't push to `main`. Push to a feature branch and open a PR.

## Before finishing a styling task

After making styling changes, run this audit:

    grep -rln "var(--ink\|var(--cream\|var(--amber\|var(--hairline\|var(--font-display\|var(--font-micro)" app/ components/

If any matches appear OUTSIDE `app/command/`, they reference vars that
only exist in the Command Center scope and will fall back to browser
defaults on other pages. Either remove the references or scope them
properly. Report any matches in the final summary.

## Admin morning-email archive

The `morning_email_archive` table snapshots every successful brief from
`/admin/morning-email` (id, sent_date, subject, stocks_json, qa_json, html,
generated_by, generated_by_email, created_at). Multiple rows per `sent_date`
are expected — each is a distinct generation, distinguished by `created_at`.
RLS is on with no policies; all access goes through service role +
`requireAdmin` in `/api/admin/morning-email/*` routes.
`/admin/morning-email/history` lists, views (srcDoc'd from the stored `html`),
and hard-deletes rows. Generation is the only write surface — no edit, no
resend from history.

## What's New notes on PRs (chat ticket #302)

When a change goes live, the chat's **What's New?** room gets a short note about it,
posted automatically by "Booker Chat Updates". The note text comes from the PR description.

- On every PR that members could notice (a new feature, a visible change, a fix someone
  might have run into), add one line to the PR description:

      What's New: You can now react to messages with a palm tree.

  One or two plain-English sentences, written for members, not developers: say what they
  can see or do now. No ticket numbers, file names, code terms or jargon.
- Leave the line out (or write `What's New: none`) for behind-the-scenes work members
  wouldn't notice: refactors, tests, tooling, CI, performance work with no visible change,
  internal admin-only plumbing. Those PRs are skipped.
- Several PRs that go live in the same production deploy share one note (bullets).
- How it works: `.github/workflows/whats-new.yml` runs on each successful Production
  deployment, `scripts/whats-new/post-whats-new.mjs` reads the `What's New:` lines of the
  PRs in that deploy, and `/api/chat/whats-new` posts them (each PR at most once).
  Admins can still post, edit or delete notes by hand in the room.
- **Pictures (#443).** A note can show up to 4 "after" pictures of the change, the way it
  looks for members now (no "before" shots, no developer screens). Commit them to
  `docs/whats-new/<pr-number>/` in the same PR (open the PR first to get its number):
  - PNG or JPEG, each under 500 KB (over 600 KB is skipped). Desktop and phone shots both fine.
  - Sorted by file name, so number them: `1-pink-theme.png`, `2-pink-on-a-phone.png`.
  - Caption = the file name without the number and extension (`2-pink-on-a-phone.png` ->
    "Pink on a phone"), or set it in an optional `captions.json`:
    `{"1-pink-theme.png": "The new Pink theme"}`. Captions show under each picture.
  - Fake test names in the shots are fine; real members' names, emails or DMs are not.
  When the PR goes live the pictures are uploaded with the note (the note shows 3; any more
  follow right after it). A PR without a folder posts text only, as before. For a PR whose
  note is already out, post its pictures once with Actions > "What's New notes" > Run workflow,
  `pictures_for_pr` = the PR number, `dry_run` off
  (`gh workflow run whats-new.yml -f pictures_for_pr=<pr> -f dry_run=false`).
  The folder is outside `public/`, so nothing is added to the app bundle.

## How much to test (builders and subagents)

GitHub runs the full unit tests, type check, build and every browser test on each PR, and
nothing merges until both required checks pass. Do not repeat all of that locally.

- Run the tests for what you changed, once: the unit test files that cover it, plus
  `npx tsc --noEmit -p .`, plus the one or two browser tests for that area. Leave the full
  `npx vitest run` and the full browser set to GitHub.
- Browser tests on this desktop run one at a time. No benchmarks, no comparing old and new,
  and no re-running tests that already passed, unless asked.
- Check as much as you need to for: a bug that is hard to reproduce, anything touching
  orders or the Trading Desk, sign-in or access rules, database migrations, and deleting data.
- Do what was asked. If you notice other work worth doing, list it at the end and leave it alone.
- A reviewing agent gets at most two rounds on a PR. Check another agent's claims against
  the code or the logs yourself before acting on them.
