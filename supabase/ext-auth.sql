-- 外部登录通道（邮箱验证码 / Google）迁移脚本
-- 在 Supabase 控制台 → SQL Editor 里执行一次即可
-- 给 mb_users 加 email 列（唯一），供邮箱验证码与 Google 登录绑定账号
alter table mb_users add column if not exists email text;
create unique index if not exists mb_users_email_key on mb_users (email) where email is not null;

-- 已存在的老账号不自动填 email，管理员可手工 update：
-- update mb_users set email = 'someone@example.com' where name = 'xiaoming';
