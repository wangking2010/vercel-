-- ============================================================
-- 文件柜：建 Storage 桶 + 只允许本人访问自己的文件
-- 使用方法：Supabase → SQL Editor → New query → 全选粘贴 → Run
-- 可重复执行，不会报错
-- ============================================================

-- 1) 建一个「私有」桶（public=false 意味着没有登录的人拿不到任何链接）
insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', false, 5242880)   -- 单文件上限 5MB
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880;

-- 2) 先删掉同名旧策略（重复跑这段 SQL 也不会报错）
drop policy if exists "files_read_own"   on storage.objects;
drop policy if exists "files_insert_own" on storage.objects;
drop policy if exists "files_update_own" on storage.objects;
drop policy if exists "files_delete_own" on storage.objects;

-- 3) 旧文件只读；新上传只经服务端签名，不保留旧客户端的覆盖/删除入口。
--    文件路径形如   <user-id>/作业.pdf
--    storage.foldername(name)[1] 就是这段 <user-id>
create policy "files_read_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'files' and (storage.foldername(name))[1] = auth.uid()::text);

-- 新文件定位只由服务端写入，浏览器不能伪造 provider/key 或访问别人的记录。
create table if not exists cabinet_files (
  user_id uuid not null references auth.users(id),
  name text not null,
  size bigint not null,
  type text not null default 'application/octet-stream',
  storage jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);
alter table cabinet_files enable row level security;
revoke all on cabinet_files from anon, authenticated;

-- 普通客户端只能读取自己目录；service_role 仅由服务端持有。
-- 升级时还须人工核查该桶是否存在其他允许写入/删除的策略，不能只依赖前端禁用按钮。
