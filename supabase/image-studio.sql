-- Image Studio: run in the existing site's Supabase SQL Editor before release.
begin;
create table if not exists public.site_image_works (
  id uuid primary key,
  owner text not null,
  quota_day date not null default ((now() at time zone 'UTC')::date),
  slot smallint not null check (slot between 1 and 5),
  prompt text not null check (length(prompt) between 1 and 2000),
  model text not null,
  size text not null,
  source_id uuid,
  mime text check (mime in ('image/png','image/jpeg','image/webp')),
  storage jsonb,
  created_at timestamptz not null default now(),
  unique (owner, quota_day, slot)
);
create index if not exists site_image_works_gallery on public.site_image_works (owner, created_at desc) where mime is not null;
alter table public.site_image_works enable row level security;
revoke all on public.site_image_works from public, anon, authenticated;
grant select, insert, update on public.site_image_works to service_role;
commit;
