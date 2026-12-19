-- ============================================================
--  小站 · 游戏云存档（卡牌冒险者·续 cav2 等）
--  用法：Supabase → SQL Editor → New query → 全选粘贴 → Run
--  可重复执行，不破坏已有数据。
--  一行 = 一个账号在一个游戏的一个存档槽（主存档 / 通关成就）。
--  存档串是游戏自带的 Base64 编码 JSON，服务端不解析、只原样存取。
-- ============================================================

create table if not exists mb_game_saves (
  id         bigint      generated always as identity primary key,
  name       text        not null,                 -- = mb_users.name
  gid        text        not null default 'cav2',  -- 游戏标识，便于以后扩展
  type       text        not null,                 -- 存档槽（主存档 / 成就等）
  save       text        not null default '',      -- 游戏自编码的存档串
  updated_at timestamptz not null default now(),
  unique (name, gid, type)
);

create index if not exists mb_game_saves_name_idx
  on mb_game_saves (name);

-- 行级安全：不开任何策略 → 浏览器 anon 完全读不到，
-- 只有服务端 service_role（/api/gamecloud）可以访问。
alter table mb_game_saves enable row level security;

comment on table mb_game_saves is '小站游戏云存档，name 关联 mb_users.name，按 (name,gid,type) 唯一';
