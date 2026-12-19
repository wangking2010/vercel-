-- ============================================================
--  镇中记忆宝 · 服务器版 数据库结构
--  用法：Supabase → SQL Editor → New query → 全选粘贴 → Run
--  可重复执行，不会报错
-- ============================================================

-- 1) 账号 ------------------------------------------------------
create table if not exists mb_users (
  name        text primary key,
  profile     text not null unique,
  salt        text not null,
  hash        text not null,
  admin       boolean not null default false,
  advanced    boolean not null default false,
  disabled    boolean not null default false,
  created_at  timestamptz not null default now()
);

-- 2) 登录会话（token 存在服务端，可随时吊销） -------------------
create table if not exists mb_sessions (
  token      text primary key,
  name       text not null,
  ip         text default '',
  device     text default '',
  created_at timestamptz not null default now()
);
create index if not exists mb_sessions_name_idx on mb_sessions(name);

-- 3) 媒体预览临时令牌（10 分钟） --------------------------------
create table if not exists mb_grants (
  token      text primary key,
  path       text not null,
  profile    text default '',
  admin      boolean default false,
  advanced   boolean default false,
  until      timestamptz not null
);

-- 4) 目录/文件授权档案 -----------------------------------------
create table if not exists mb_acl (
  path    text primary key,
  owner   text default '',
  grants  jsonb not null default '[]'::jsonb
);

-- 5) 文件索引（本体在 Storage 桶里，这里只存元数据） -------------
create table if not exists mb_files (
  path    text primary key,
  parent  text,
  name    text not null,
  is_dir  boolean not null default false,
  size    bigint not null default 0,
  mtime   timestamptz not null default now()
);
create index if not exists mb_files_parent_idx on mb_files(parent);

-- 空定位始终指向原 Supabase 对象；不扫描、不搬运、不删除旧对象。
alter table mb_files add column if not exists storage jsonb;

create table if not exists mb_uploads (
  token text primary key,
  owner text not null,
  namespace text not null,
  path text not null,
  "create" boolean not null,
  size bigint not null,
  storage jsonb not null,
  until timestamptz not null,
  state text not null default 'pending'
);
alter table mb_uploads enable row level security;
revoke all on mb_uploads from anon, authenticated;

-- 6) 个人设置（书架、阅读偏好、公告已读版本） --------------------
create table if not exists mb_settings (
  profile text primary key,
  data    jsonb not null default '{}'::jsonb
);

-- 7) 分页索引缓存 ----------------------------------------------
create table if not exists mb_reader (
  path    text primary key,
  version text,
  type    text,
  data    jsonb
);

-- 8) TXT 独占编辑锁 --------------------------------------------
create table if not exists mb_edit (
  path  text primary key,
  owner text,
  key   text,
  until timestamptz
);

-- 9) 全局开关（只读、开放注册、传输上限…） -----------------------
create table if not exists mb_meta (
  k text primary key,
  v jsonb
);

-- 10) 运营日志 -------------------------------------------------
create table if not exists mb_logs (
  id     bigserial primary key,
  at     timestamptz not null default now(),
  kind   text,
  detail text
);
create index if not exists mb_logs_at_idx on mb_logs(at desc);

-- 11) 聊天记录（seq 是房间内的 1,2,3…，与 SD 卡版一致） ----------
create table if not exists mb_chat (
  id           bigserial primary key,
  room         text not null,
  seq          bigint not null,
  profile      text,
  user_name    text,
  display_name text,
  text         text,
  nonce        text,
  file         text,
  size         bigint,
  reply        bigint,
  event        text,
  target       bigint,
  recalled     boolean not null default false,
  stored       text,
  at           timestamptz not null default now(),
  unique (room, seq)
);
create index if not exists mb_chat_room_seq_idx on mb_chat(room, seq);

-- 12) 好友关系 / 昵称 / 已读游标 -------------------------------
create table if not exists mb_rooms (
  room         text primary key,
  from_profile text,
  to_profile   text,
  status       text,
  updated_at   timestamptz not null default now()
);
create table if not exists mb_nick (
  profile text primary key,
  name    text
);
create table if not exists mb_read (
  profile text,
  room    text,
  seen    bigint not null default 0,
  primary key (profile, room)
);

-- 13) 行级安全：全部只允许服务端（service_role）访问 -------------
--     浏览器拿到的 anon key 读不到任何一行。
alter table mb_users     enable row level security;
alter table mb_sessions  enable row level security;
alter table mb_grants    enable row level security;
alter table mb_acl       enable row level security;
alter table mb_files     enable row level security;
alter table mb_settings  enable row level security;
alter table mb_reader    enable row level security;
alter table mb_edit      enable row level security;
alter table mb_meta      enable row level security;
alter table mb_logs      enable row level security;
alter table mb_chat      enable row level security;
alter table mb_rooms     enable row level security;
alter table mb_nick      enable row level security;
alter table mb_read      enable row level security;

-- 14) 私有存储桶（文件本体） ------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('memory', 'memory', false, 52428800)
on conflict (id) do update
  set public = false,
      file_size_limit = 52428800;

-- 15) 顺手清掉过期会话/预览令牌（可选，手动执行） ----------------
-- delete from mb_sessions where created_at < now() - interval '30 days';
-- delete from mb_grants   where until < now();

-- ============================================================
-- 16) 2026-11 大改版：账号扩展信息 + 用户偏好 + 用户自带密钥
--     （已经跑过旧版 schema 的项目，重跑本文件即可完成升级）
-- ============================================================

alter table mb_users add column if not exists real_name text not null default '';
alter table mb_users add column if not exists gender    text not null default '';
alter table mb_users add column if not exists bio       text not null default '';

-- 用户偏好（首页显示选项、天气城市、自定义事件、背诵内容、AI 模型选择等）
create table if not exists mb_prefs (
  name       text not null,
  k          text not null,
  v          jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (name, k)
);

-- 用户自带 AI 密钥（服务端用 MB_SECRET_KEY 做 AES-256-GCM 加密后入库，永不回传明文）
create table if not exists mb_secrets (
  name       text primary key,
  provider   text not null default '',
  secret     text not null,
  updated_at timestamptz not null default now()
);

alter table mb_prefs   enable row level security;
alter table mb_secrets enable row level security;

-- ============================================================
-- 17) 2026-12 yjy币签到系统（可玩原型）
--     已经跑过旧版 schema 的项目，重跑本文件即可完成升级
-- ============================================================

-- 每个账号一个钱袋：初始 5 yjy币。last_day / bonus_day 用北京时间 YYYY-MM-DD
create table if not exists mb_wallet (
  name            text primary key,
  balance         integer not null default 5,
  streak          integer not null default 0,
  last_day        text not null default '',
  bonus_day       text not null default '',
  suggestion_week text not null default '',
  updated_at      timestamptz not null default now()
);

-- 收支流水：kind = checkin / bonus / suggestion
create table if not exists mb_checkin_log (
  id         bigint generated always as identity primary key,
  name       text not null,
  day        text not null,
  kind       text not null,
  reward     integer not null default 0,
  created_at timestamptz not null default now()
);

-- 每周一次的建议（50 字以上 +5 yjy币）
create table if not exists mb_suggestions (
  id         bigint generated always as identity primary key,
  name       text not null,
  who        text not null default '',
  text       text not null,
  week       text not null,
  reward     integer not null default 5,
  created_at timestamptz not null default now()
);

alter table mb_wallet      enable row level security;
alter table mb_checkin_log enable row level security;
alter table mb_suggestions enable row level security;
