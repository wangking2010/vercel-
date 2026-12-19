-- ============================================================
--  小站 · 人生重开模拟器排行榜
--  用法：Supabase → SQL Editor → New query → 全选粘贴 → Run
--  可重复执行，不破坏已有数据。
--  排行榜成绩通过 mb_users.name 与记忆宝账号系统关联。
-- ============================================================

create table if not exists mb_game_scores (
  id          bigint generated always as identity primary key,
  game        text        not null default 'life-restart',  -- 游戏标识，便于以后扩展其它小游戏
  name        text        not null,                          -- = mb_users.name
  display     text        not null default '',               -- 昵称快照（real_name 或 name）
  score       integer     not null,                          -- 总评分数
  age         integer     not null default 0,                -- 享年
  judge       text        not null default '',               -- 总评评语，如“传说”
  talents     jsonb       not null default '[]'::jsonb,      -- 本局天赋 id 列表
  created_at  timestamptz not null default now()
);

create index if not exists mb_game_scores_game_score_idx
  on mb_game_scores (game, score desc, created_at asc);
create index if not exists mb_game_scores_name_idx
  on mb_game_scores (name);

-- 行级安全：只允许服务端 service_role 访问，浏览器 anon 读不到。
alter table mb_game_scores enable row level security;

-- 每个账号在同一游戏只保留最高分的一条记录。
-- 应用层提交时用下面的 SQL 语义：仅当新分数更高才更新。
-- （在 API 里用 RPC / 条件更新实现，不依赖唯一约束，避免并发冲突。）

comment on table mb_game_scores is '小站小游戏排行榜，name 关联 mb_users.name';
