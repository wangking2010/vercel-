-- ============================================================
--  「我的小站」云端数据库结构（Supabase / PostgreSQL）
--  用法：Supabase 控制台 → 左侧 SQL Editor → 新建查询 → 全选粘贴 → Run
--  可以重复执行，不会破坏已有数据。
-- ============================================================

-- ---------- 1. 用户资料（用户名 + 角色） ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text unique not null,
  role       text not null default 'member',
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_read" on public.profiles;
create policy "profiles_read" on public.profiles for select using (true);

-- 注册时自动建资料：**第一个注册的账号自动成为管理员**
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, username, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1)),
    case when not exists (select 1 from public.profiles) then 'admin' else 'member' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 判断当前用户是不是管理员（供后面的策略使用）
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- 2. 首页文字（只有一行，管理员可改，所有人可读） ----------
create table if not exists public.site_text (
  id         int primary key default 1,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint site_text_single check (id = 1)
);

insert into public.site_text (id, data) values (1, '{}'::jsonb) on conflict (id) do nothing;

alter table public.site_text enable row level security;

drop policy if exists "site_text_read"  on public.site_text;
drop policy if exists "site_text_write" on public.site_text;
create policy "site_text_read"  on public.site_text for select using (true);
create policy "site_text_write" on public.site_text for update using (public.is_admin()) with check (public.is_admin());

-- ---------- 3. 笔记（所有人可读，只有作者能增删） ----------
create table if not exists public.notes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  author     text,
  title      text not null,
  content    text not null,
  source     text default 'ai',
  created_at timestamptz not null default now()
);

alter table public.notes enable row level security;

drop policy if exists "notes_read"   on public.notes;
drop policy if exists "notes_insert" on public.notes;
drop policy if exists "notes_delete" on public.notes;
drop policy if exists "notes_update" on public.notes;
create policy "notes_read"   on public.notes for select using (true);
create policy "notes_insert" on public.notes for insert with check (auth.uid() = user_id);
create policy "notes_update" on public.notes for update using (auth.uid() = user_id or public.is_admin());
create policy "notes_delete" on public.notes for delete using (auth.uid() = user_id or public.is_admin());

create index if not exists notes_created_idx on public.notes (created_at desc);

-- ---------- 4. AI 对话记录（私有：只有本人可见） ----------
create table if not exists public.chats (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  title      text,
  messages   jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.chats enable row level security;

drop policy if exists "chats_all" on public.chats;
create policy "chats_all" on public.chats for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists chats_updated_idx on public.chats (updated_at desc);

-- ---------- 5. 留言板（所有人可读，登录后可写，本人/管理员可删） ----------
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users(id) on delete set null,
  name       text not null,
  content    text not null,
  created_at timestamptz not null default now()
);

alter table public.messages enable row level security;

drop policy if exists "msg_read"   on public.messages;
drop policy if exists "msg_insert" on public.messages;
drop policy if exists "msg_delete" on public.messages;
create policy "msg_read"   on public.messages for select using (true);
create policy "msg_insert" on public.messages for insert with check (auth.uid() is not null and auth.uid() = user_id);
create policy "msg_delete" on public.messages for delete using (auth.uid() = user_id or public.is_admin());

create index if not exists messages_created_idx on public.messages (created_at desc);

-- ---------- 完 ----------
-- 提示：把 qwwq 设为管理员（第一个注册的账号已自动是管理员，
--       如果顺序搞反了，把下面的名字改成你的用户名再执行一次）：
-- update public.profiles set role = 'admin'  where username = 'qwwq';
-- update public.profiles set role = 'member' where username <> 'qwwq';
