# The Options Guy Alerts — Mac Mini Telegram Relay Setup

This guide explains how to attach the second Telegram source (**The Options Guy - Alerts (New)**, numeric chat ID `-1003249968485`) to the **existing authenticated TDLib listener on the Mac Mini**, right beside the Gainers relay.

Do **not** open a second Telegram session, duplicate the listener process, or modify TraderRadio / Slack delivery. Both relays share the same TDLib client and coordinate shutdown so both outboxes drain cleanly before closing TDLib.

## Prerequisites

Before enabling on the Mac Mini:

1. **Database migration applied**: `supabase/migrations/20261203120000_chat_options_alerts.sql` is applied in production.
2. **App deployed & server env vars set** (in Vercel / hosting environment):
   - `CHAT_OPTIONS_INGEST_TOKEN` — a newly generated random secret, **at least 32 characters** (different from `CHAT_GAINERS_INGEST_TOKEN`). Generate with `openssl rand -hex 32`.
   - `CHAT_OPTIONS_TELEGRAM_CHANNEL_ID` — `-1003249968485`
   - `CHAT_OPTIONS_START_AT` — `2026-11-01T00:00:00Z` (must be `<=` the relay's `CHAT_OPTIONS_START_AT` so November alerts are accepted).
3. **Telegram account access**: The authenticated Telegram account used by `squawkbox-telegram-tdlib.mjs` must be a member/subscriber of channel `-1003249968485`.

## Step 1: Update the relay runtime files on the Mac Mini

Back up the existing `lib/gainers/` directory and `scripts/squawkbox-telegram-tdlib.mjs` first.

1. Copy the updated three runtime CJS files from this repository (`scripts/gainers/`) into `lib/gainers/` adjacent to the listener:
   - `gainers-relay.cjs` (adds `/api/chat/options/ingest` to the destination allow-list and allows up to 10,000 characters for that destination; Gainers behavior and state format are unchanged)
   - `gainers-adapter.cjs` (unchanged)
   - `gainers-listener-glue.cjs` (adds `attachConfiguredOptions` and shared SIGINT/SIGTERM drain across both relays)
2. Update the 10-line insertion block in `scripts/squawkbox-telegram-tdlib.mjs` to match `scripts/gainers/telegram-listener-gainers.patch`:
   - If the Gainers patch was already applied, update the existing `CHAT_GAINERS_RELAY` block in place so it checks `process.env.CHAT_GAINERS_ENABLED === "1" || process.env.CHAT_OPTIONS_ENABLED === "1"` and calls `glue.attachConfiguredOptions?.({ client })` when `CHAT_OPTIONS_ENABLED === "1"`.
   - If the listener has not yet been patched, generate and verify a fresh insertion-only patch against a read-only snapshot using `node make-listener-patch.cjs /path/to/snapshot.mjs` and review the diff before applying.
3. Run a syntax check on the listener:
   ```bash
   node --check scripts/squawkbox-telegram-tdlib.mjs
   ```

## Step 2: Configure environment variables (private process config only)

Add these six environment variables to the listener's private process configuration (launchd plist / `.env` outside any git checkout; **never** commit tokens or pass them on the command line):

| Variable | Value |
| --- | --- |
| `CHAT_OPTIONS_ENABLED` | `1` |
| `CHAT_OPTIONS_TELEGRAM_CHANNEL_ID` | `-1003249968485` |
| `CHAT_OPTIONS_START_AT` | `2026-11-01T00:00:00Z` |
| `CHAT_OPTIONS_INGEST_URL` | `https://chat.robbooker.com/api/chat/options/ingest` (or the approved production chat host) |
| `CHAT_OPTIONS_INGEST_TOKEN` | Same 32+ char secret set on the chat server (kept private; never logged or written to state) |
| `CHAT_OPTIONS_STATE_FILE` | Absolute path to a **separate** persistent private local file, e.g. `/var/lib/squawkbox/options-outbox.json` or `$HOME/.local/state/squawkbox/options-outbox.json` |

### State file location rules

- Must be an **absolute path** on persistent local disk.
- Must be **outside** any git checkout, synced folder (iCloud/Dropbox), or web/public directory.
- Must be a **different file** from `CHAT_GAINERS_STATE_FILE` (one relay instance owns one state file; never point two relays at the same file).
- Created automatically with mode `0600` (parent directory `0700`) and updated via fsync + atomic rename.
- **Do not delete or reset this file during deploys.** Once created, it pins `sourceChannelId`, `activationAt`, and `destination`; changing those later refuses startup rather than silently replaying.

### Notes on `activationAt` in the past (`2026-11-01T00:00:00Z`)

- On startup, reconnect, and every 5-minute repair sweep, the relay calls TDLib `getChatHistory` in pages of 100 (`only_local: false`) backwards until it passes `2026-11-01T00:00:00Z` or runs out of history.
- Recovered alerts are delivered serially in chronological order (oldest first) with `created_at` set to each message's original Telegram timestamp.
- **No bell spam on backfill**: Any alert arriving more than 10 minutes after its original Telegram time (`created_at < now() - interval '10 minutes'`) is stored silently with zero bell notifications. Only fresh alerts (within 10 minutes) notify room members.
- **Limits to keep in mind**:
  - `CHAT_OPTIONS_START_AT` on the chat server must be `<=` `CHAT_OPTIONS_START_AT` on the Mac Mini; otherwise older backfilled messages return HTTP 400 and are quarantined locally.
  - Because every recovery scans back to `activationAt` and there is no state compaction yet, keep `activationAt` reasonably close to when history is needed (`2026-11-01T00:00:00Z` is a few dozen messages at a few posts/day).
  - Plain text (and media captions, if any) up to 10,000 characters and 32 KB JSON are forwarded. Empty or media-only messages without text are recorded locally as `unsupported` and refused by the server.
  - Telegram message edits (`updateMessageContent`) are not forwarded by this relay (same as Gainers; each accepted payload is immutable across retries).

## Step 3: Restart and verify

1. Restart the listener service in `--watch` mode (`--list-chats` and `--dump-messages` never attach either relay).
2. Confirm both structured startup lines appear in operational logs (neither prints any token):
   - `{"component":"chat-gainers","event":"attached",...}` (if Gainers is enabled)
   - `{"component":"chat-options","event":"attached","sourceChannelId":"-1003249968485","sourceTitle":"The Options Guy - Alerts (New)"}`
   - If you see `"event":"disabled-invalid-configuration"`, re-check the six env vars above (especially `CHAT_OPTIONS_INGEST_URL` path `/api/chat/options/ingest`, UTC ISO timestamp format ending in `Z`, absolute `CHAT_OPTIONS_STATE_FILE`, and that the Telegram account can read `-1003249968485`). Gainers and TraderRadio keep running even if Options fails config validation.
3. Confirm November backfill delivery in logs:
   - Look for `{"component":"chat-options","event":"delivered","sourceMessageId":...,"status":200}` entries.
   - Open `/chat?room=options-alerts` as an LB, SS, or Rockwell member and verify the November alerts appear in chronological order under **The Options Guy** > **Alerts**, authored by **The Options Guy**, with line breaks preserved and no member notification spam.
   - Verify no `authentication-failure` (401/403) or `quarantined` (400/409) events occurred.
4. Post a real live test or wait for the next alert on the channel and confirm it appears promptly and rings the bell for eligible members.

## How to turn it off

1. Set `CHAT_OPTIONS_ENABLED=0` (or remove `CHAT_OPTIONS_ENABLED`) in the listener's private process configuration.
2. Restart the listener service.
3. Leave `CHAT_OPTIONS_STATE_FILE` on disk if you plan to re-enable later (it preserves deduplication state and watermark so already-delivered alerts are not re-sent).
4. Turning off Options has **no effect** on the Gainers relay, TraderRadio, or Slack delivery.
