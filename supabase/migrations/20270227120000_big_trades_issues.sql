-- The issues of the Big Trades newsletter (Inner Circle members).
--
--  * They live here, not in the repository: the repository is public and an issue is for members.
--  * released_at empty (or still ahead) keeps an issue to admins, for a look before it goes out.
--  * Who may read one is decided on the server (canUseInnerCircleApps, lib/clubAppsAccess.ts).
--  * RLS on with no policies: only the server's service role reads or writes it.
--  * Additive only. It refers to no other table, chat_accounts included.
create table public.big_trades_issues(
 slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
 title text not null check (length(btrim(title)) between 1 and 140),
 line text not null default '' check (length(line) <= 240),
 issue_date date not null,
 markdown text not null check (length(markdown) between 1 and 200000),
 charts jsonb not null default '{}'::jsonb check (jsonb_typeof(charts) = 'object'),
 released_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);

alter table public.big_trades_issues enable row level security;
revoke all on public.big_trades_issues from public, anon, authenticated;
grant select, insert, update, delete on public.big_trades_issues to service_role;
