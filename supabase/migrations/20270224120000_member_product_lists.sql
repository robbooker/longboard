-- People the team knows to have one of the other products, from a list kept outside the app
-- (Liz, 12-30: the Mastermind members in the mailing tool).
--
--  * For labels on the member pages only. It gives NO access: no access check reads it, and access
--    still comes from member_entitlements and the connected accounts, as before.
--  * One row per product and email, the email trimmed and in lower case like member_people.email.
--  * The rows are personal data, so they are loaded by hand and never live in this repository.
--  * RLS on with no policies: only the server's service role reads or writes it.
--  * Additive only. It refers to no other table, chat_accounts included.
create table public.member_product_lists(
 product text not null check (product in ('ss-mastermind')),
 email text not null check (email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+$' and length(email) <= 320),
 listed_at timestamptz not null default now(),
 primary key (product, email)
);

alter table public.member_product_lists enable row level security;
revoke all on public.member_product_lists from public, anon, authenticated;
grant select, insert, update, delete on public.member_product_lists to service_role;
