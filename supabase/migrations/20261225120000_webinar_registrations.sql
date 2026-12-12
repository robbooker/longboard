-- Public webinar registration table for landing-page signups.
--
--  * webinar_registrations: one row per (webinar_slug, email). Re-registering updates
--    first_name and updated_at while preserving the earliest created_at.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the
--    service role reads and writes through server-side API routes.
--
-- Rollback: supabase/rollbacks/20261225120000_webinar_registrations.down.sql

create table public.webinar_registrations (
  id uuid primary key default gen_random_uuid(),
  webinar_slug text not null check (char_length(webinar_slug) between 1 and 80),
  first_name text not null check (char_length(first_name) between 1 and 60),
  email text not null check (char_length(email) between 3 and 320 and email = lower(email)),
  utm_source text check (utm_source is null or char_length(utm_source) <= 200),
  utm_medium text check (utm_medium is null or char_length(utm_medium) <= 200),
  utm_campaign text check (utm_campaign is null or char_length(utm_campaign) <= 200),
  utm_content text check (utm_content is null or char_length(utm_content) <= 200),
  utm_term text check (utm_term is null or char_length(utm_term) <= 200),
  referrer text check (referrer is null or char_length(referrer) <= 200),
  flagged boolean not null default false,
  confirmation_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint webinar_registrations_slug_email_key unique (webinar_slug, email)
);

create index webinar_registrations_slug_created_idx
  on public.webinar_registrations (webinar_slug, created_at desc);

create index webinar_registrations_slug_confirmation_sent_idx
  on public.webinar_registrations (webinar_slug, confirmation_sent_at desc)
  where confirmation_sent_at is not null;

alter table public.webinar_registrations enable row level security;

revoke all on public.webinar_registrations from public, anon, authenticated, service_role;
grant select, insert, update on public.webinar_registrations to service_role;
