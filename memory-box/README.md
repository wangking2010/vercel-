# 镇中记忆宝 · 服务器版（挂在小站 /memory/）

把原本跑在 **ESP32-S3 + SD 卡**上的“镇中记忆宝”改成跑在 **Vercel + Supabase** 上的在线版本，
并且**直接并入小站项目**，作为小站的一个子页：`https://你的小站/memory/`。

- 前端：`../memory/`（原固件构建产物，仅改了 API 前缀与静态资源前缀，界面与交互完全不变）
- 后端：`../api/mb/[...route].js`（入口转发）+ `api/[...route].js`（全部接口实现）+ `lib/`
- 数据库：和小站共用同一个 Supabase 项目（表全部 `mb_` 前缀，互不干扰）

```
memory-box/
├─ api/[...route].js  全部接口（1 条 catch-all，对照 firmware/main/web.c 逐条复刻）
├─ lib/
│  ├─ http.js         请求/响应工具、环境变量
│  ├─ supa.js         Supabase 访问层（纯 fetch，零依赖）
│  ├─ policy.js       路径与权限规则（对照 firmware/main/policy.c）
│  ├─ auth.js         账号 / 会话 / 预览令牌（对照 firmware/main/auth.c）
│  ├─ acl.js          目录授权档案（对照 firmware/main/file_access.c）
│  ├─ files.js        文件索引 + 对象存储（对照 firmware/main/storage.c）
│  ├─ chat.js         聊天室（对照 firmware/main/chat.c + chat_store.c）
│  └─ logs.js         运营日志
├─ sql/schema.sql     数据库结构（Supabase SQL Editor 一键执行）
├─ scripts/dev-server.mjs   本地预览（同时起小站 + 记忆宝）
└─ tests/             离线自测（57 项断言，不联网）
```

## 与独立版的区别

| 事项 | 说明 |
| --- | --- |
| 访问路径 | `/memory/`（首页导航和按钮已加好入口） |
| API 前缀 | `/api/mb/*`（避开小站自己的 `/api/chat`、`/api/sb/*`） |
| 大文件上传 | **超过 3 MiB 自动走直传**：浏览器直接 PUT 到 Supabase Storage（签名 URL），不经过云函数，上限恢复到 100 MiB |
| 热点相关 | 已按需求移除（“修改热点密码”按钮和相关提示文案） |

## 部署步骤

### 1. 初始化 Supabase（就是小站现在用的那个项目）

Supabase 控制台 → **SQL Editor** → New query → 把 `sql/schema.sql` 全文粘贴 → **Run**。
它会建好 14 张表（全部开启 RLS，浏览器侧 anon key 读不到任何数据）并创建私有存储桶 `memory`。

### 2. 在小站项目里配置环境变量

Vercel（小站项目）→ Settings → Environment Variables（Production + Preview 都要）：

| 变量 | 值 |
| --- | --- |
| `SUPABASE_URL` | `https://uwxzymouxrfnmzdvjoxb.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API → **service_role**（保密，别填进前端） |
| `MB_BUCKET` | `memory` |
| `MB_ADMIN_PASSWORD` | 内置管理员 `admin` 的初始密码（默认 `zzhdzj`） |
| `MB_QUOTA_BYTES` | 后台显示的总容量，默认 `1073741824`（1 GiB） |
| `MB_MAX_UPLOAD_BYTES` | 直传单文件上限，默认 100 MiB（Supabase 免费版单文件上限 50 MB，按需调整） |

然后照常 `npx vercel --production` 部署小站即可，记忆宝会一起上线。
首次访问 `/memory/` 会自动创建 `admin` 账号和 `/shared`、`/users` 目录。

### 3. 本地预览（可选）

```powershell
cd memory-box
npm run dev:fake     # 内存假数据库，数据重启即清空，管理员 admin / zzhdzj
#     小站        → http://127.0.0.1:8788/
#     镇中记忆宝  → http://127.0.0.1:8788/memory/
node --env-file=.env scripts/dev-server.mjs   # 连真实 Supabase
```

## 与 SD 卡版的差异

| 事项 | SD 卡版 | 服务器版 |
| --- | --- | --- |
| 存储 | exFAT SD 卡 | Supabase Storage 私有桶 + Postgres 索引 |
| 密码 | PBKDF2 | PBKDF2-SHA256（12 万次迭代，独立盐），账号数据存 Postgres |
| 账号 | 注册后自动建 `/users/<name>` | 同（注册接口复刻） |
| 聊天消息 id | 房间内 1,2,3… | 相同（房间内自增 seq，前端逻辑无感知） |
| 上传上限 | 100 MiB | **100 MiB**（>3 MiB 走直传；≤3 MiB 仍走云函数） |
| 阅读/预览上限 | TXT 256 KiB 分页、EPUB 24 MiB… | 相同（由前端自身控制） |
| 热点 / Wi-Fi | 有 | 已移除（服务器没有热点） |
| HTTPS | 自签名证书 | Vercel 自动签发，无证书警告 |

## 更新前端

以后改了 `H:\codex\esp32\web\src`，重新构建并同步：

```powershell
cd H:\codex\esp32\web
# 清空 dist 后按子路径构建（注意 git bash 要加 MSYS_NO_PATHCONV=1）
rm -rf dist; MSYS_NO_PATHCONV=1 WEB_BASE=/memory node build.mjs
# 把 dist 里除 assets.h、*.gz、manifest.json、build-report.json 外的内容
# 覆盖到小站的 memory/ 目录
```

注意：前端源码里的 API 前缀已改为 `/api/mb/`，如果以后要烧回 ESP32 固件，
需要用 `H:\codex\esp32\src.bak-20261116` 里的原始源码（已备份）。

## 自测

```powershell
npm test
```

94 项断言：会话/登录/注册、目录与文件读写、Range 下载、权限边界（私有目录、共享区、高级用户）、编辑独占锁、预览令牌、公告、**离线网页 `/site` 通道（html 与相对资源、越权路径、过期令牌）**、**yjy币签到（首签/重复签/连续天数/逢 5 奖励/益智题/每周建议）**、聊天（发送/幂等/撤回/会话列表）、复制/分享/冲突改名、设置与分页索引、维护后台、删除与改名、**大文件直传（签名/写入/登记/冲突/上限）**。全部通过后再部署。

## 2026-12 签到系统与 yjy币（v2.5.0）

**无需建表、无需重跑 schema.sql**：yjy币账本存在现成的 `mb_meta` 表里（key = `yjy:wallet:<账号>`，value 是一个 jsonb 对象，内含余额、连续天数、签到日、流水与建议）。这样即使进不了 Supabase 后台也能照常签到。`sql/schema.sql` 末尾虽保留了三张独立表的定义，但运行代码并不依赖它们，建不建都行。

- 首页 `index.html` 现在是签到现场；原来的首页完整保留在 `home.html`，导航里叫「主页合集」。
- 记忆宝 `/memory/` 右下角有浮动「签到」按钮，打开的是同一个签到面板。
- `games.html` 更名「网站集成」，补入洛谷与算法站点清单。
- 奖励规则：首签 +1，连续第 2 天起 +2，连续天数逢 5 当天 +4；益智小题 +2/天；50 字以上建议 +5/周。新账号初始 5 yjy币。
- 这一轮是**可玩原型**：yjy币只记账，还没有接生图与 token 扣费。

## 安全说明

- `SUPABASE_SERVICE_ROLE_KEY` 只存在 Vercel 环境变量里，浏览器永远拿不到。
- 所有表开启 RLS 且无匿名策略；anon key 直连查不到数据。
- 文件本体放在私有桶，只能通过 `/api/file`（带会话或 10 分钟预览令牌）读取。
- 记忆宝里的 `.html` 走 `/site/<10 分钟令牌>/<路径>`（`vercel.json` 重写到 `api/rawsite/[...file].js`）：只放行令牌授权目录内的文件，网页文档带 `CSP: sandbox`，即使把链接直接粘进地址栏打开，也是一个读不到本站 Cookie 与 localStorage 的不透明源。
- yjy币账本用服务端时间（北京时间）判重，查询串与答题奖励都只认登录态；流水记在 `mb_meta` 的账本 jsonb 里（保留最近 200 条），重复请求不会重复加币。原型阶段只记账，尚未接生图与 token 扣费。
- 直传签名 URL 只对**单个对象 key** 有效、有效期 2 小时，且登记时服务端会复核权限与大小。
- 密码哈希、会话吊销、路径校验（含 `..`、保留目录 `.memory-*`）均对照固件规则复刻。

## 2026-11-16 大改版增量

| 功能 | 说明 |
| --- | --- |
| 引导页 | `welcome.html`：未登录访问任何页面都会被 `assets/guard.js` 送来这里；含简介/指南/友链/免责声明、极光+粒子动画、背景风格选择、登录/注册卡 |
| 注册扩展 | 注册时收集真实姓名与性别；实名只在站内身份（首页右上角）显示，用户列表等公开页面不显示 |
| 用户列表 | `users.html`（`GET /api/mb/users`）：用户名、性别、签名、加入时间 |
| 个人界面 | `profile.html`：空间占用比例（个人/公共各 1 GiB 软限制）、签名编辑、AI 模型选择与自带密钥 |
| 上传配额 | `MB_USER_QUOTA_BYTES` / `MB_SHARED_QUOTA_BYTES`（默认各 1 GiB），超出返回明确报错 |
| 视频限制 | 普通用户上传视频（mp4/mkv/webm 等）返回 403，管理员不受限 |
| 自带 AI 密钥 | `POST /api/mb/secret`：密钥经 `MB_SECRET_KEY`（环境变量）派生 AES-256-GCM 加密入库，永不回传明文；AI 对话（/api/chat）自动注入用户的密钥与模型，前端不用填 |
| 首页个性化 | 首页右上角「⚙ 首页」：开关 每日一句/考试倒计时/天气/自定义事件/笔记/日历/背诵，设置天气城市、自定义事件、背诵内容；存 `mb_prefs` 表（`/api/mb/prefs`），换设备跟随账号 |

新表：`mb_prefs`（用户偏好）、`mb_secrets`（加密密钥）；`mb_users` 新增 `real_name / gender / bio` 列——已在 `sql/schema.sql` 末尾，重跑一遍即可完成升级。
部署新增环境变量：`MB_SECRET_KEY`（必填，用于加密用户密钥）、可选 `MB_USER_QUOTA_BYTES` / `MB_SHARED_QUOTA_BYTES`。

## 引导页内容系统（v2.2.0）

- `GET /api/mb/site`：公开读取引导页文案与版本记录（未登录可读）。
- `POST /api/mb/site`：管理员保存全部分区文案（sections 数组：title/en/lead/paragraphs/faq）。
- `POST /api/mb/site/changelog`：管理员追加一条版本记录。
- 数据存 `mb_meta` 表（key=`site`）；默认文案与代码级版本记录在 `memory-box/content/site.js`——**每次改版往 CHANGELOG 数组最上面加一条**，管理员在数据库里的追加条目会与代码条目合并按日期倒序展示。
- 管理员编辑入口：`welcome.html?edit=1`（登录管理员可见顶部工具条），或个人界面身份卡下的「✎ 编辑引导页文案与版本记录」。
