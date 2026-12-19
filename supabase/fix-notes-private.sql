-- ============================================================
--  修正：笔记改为「只有本人可见」
--  在 Supabase → SQL Editor 里粘贴执行一次即可（可重复执行）
-- ============================================================

drop policy if exists "notes_read"   on public.notes;
drop policy if exists "notes_insert" on public.notes;
drop policy if exists "notes_update" on public.notes;
drop policy if exists "notes_delete" on public.notes;

-- 只有作者本人能读自己的笔记（管理员也看不到别人的）
create policy "notes_read"   on public.notes for select using (auth.uid() = user_id);

-- 只能插入以自己的名义的笔记
create policy "notes_insert" on public.notes for insert with check (auth.uid() = user_id);

-- 只能改自己的
create policy "notes_update" on public.notes for update using (auth.uid() = user_id);

-- 只能删自己的
create policy "notes_delete" on public.notes for delete using (auth.uid() = user_id);

-- 顺便确认一句：AI 对话记录（chats）本来就只有本人可见，不用改。

-- ============================================================
--  新增：游戏《1% 造物主》的云端存档表
-- ============================================================
create table if not exists public.game_saves (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  state      jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.game_saves enable row level security;

drop policy if exists "saves_all" on public.game_saves;
create policy "saves_all" on public.game_saves for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

