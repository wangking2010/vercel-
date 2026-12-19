# 把 Open WebUI 部署到 Hugging Face Spaces

目的：不买服务器、不抢免费 VM，先花半小时把 Open WebUI 真正跑起来用一次。
定位是**临时算力壳**——界面能跑、模型能聊，但数据默认不留。

- 需要时间：约 30 分钟（其中 10 分钟在等构建）
- 需要花钱：0 元
- 需要准备：Hugging Face 账号、能访问 huggingface.co 的网络

---

## 第 0 步：先说清你会拿到什么

一个形如 `https://你的用户名-你的space名.hf.space` 的网址，打开就是完整的 Open WebUI：
可以注册账号、切换模型、建知识库、装工具。

它**不是**你的服务器：

- 没有终端，进不去敲命令
- 只能跑这一个容器，不能 `docker run` 别的
- 48 小时没人访问会休眠，再打开要等 1–2 分钟
- 免费档没有持久盘，容器重建 = 数据回到初始

---

## 第 1 步：注册并确认能打开网站

1. 打开 <https://huggingface.co/join> 注册（邮箱即可，不需要信用卡）
2. 注册后回首页，确认页面能正常加载（国内直连不通的话先开代理）

---

## 第 2 步：新建一个 Docker 类型的 Space

1. 右上角头像 → **New Space**
2. 填写：
   - **Space name**：随便，例如 `my-openwebui`（会成为网址的一部分，之后不好改）
   - **License**：选 `mit` 或留空
   - **Select the Space SDK**：选 **Docker** → 再选 **Blank**
   - **Space hardware**：保持默认 `CPU basic · 2 vCPU · 16 GB · FREE`
3. 点 **Create Space**

创建后会进入一个空仓库页面，提示你上传文件。

> 免费账号创建 Space 时**没有 Private 选项**，只能公开。这不影响安全，原因见第 5 步。

---

## 第 3 步：上传两个文件

需要上传的是本目录 `hf-space/` 里的**文件本身**（不是文件夹）：

- `Dockerfile`
- `README.md`

两种方式任选：

**方式 A（网页，推荐）**
在 Space 页面点 **Files** 标签 → **Add file** → **Upload files** → 把这两个文件拖进去 → **Commit changes to main**。

**方式 B（命令行）**
```bash
git clone https://huggingface.co/spaces/你的用户名/my-openwebui
cd my-openwebui
cp /path/to/hf-space/Dockerfile /path/to/hf-space/README.md .
git add . && git commit -m "add dockerfile" && git push
```
推送时用户名填 HF 用户名，密码填 **Access Token**（头像 → Settings → Access Tokens → 新建，选 write 权限）。

上传完成后，Space 会自动开始构建，页面顶部出现 `Building`。

---

## 第 4 步：等构建完成

- 首次构建要拉 2 GB 左右的镜像，通常 **5–12 分钟**
- 页面会依次显示 `Building` → `Running`
- 如果显示 `Runtime error`，点 **Logs** 看最后几十行，常见原因是网络拉不到镜像，重新 Build 一次通常就好（点右上角 ⋯ → **Restart this Space**）

看到 `Running` 后，Space 页面右上角的 **⋮ → Embed this Space** 里能拿到 **Direct URL**，形如：

```
https://xxxx-xxxx.hf.space
```

---

## 第 5 步【关键，别跳过】立刻抢注管理员

**这是整件事里唯一有真实风险的一步。**

原因：免费 Space 是公开的，理论上任何人都能打开这个网址。而 Open WebUI 的规则是
**第一个注册的账号自动成为管理员**。

已做的防护：Dockerfile 里设了 `DEFAULT_USER_ROLE=pending`，陌生人即使注册成功也只是
「待审批」状态，用不了模型。但这不代表可以放着不管。

构建完成后的**几分钟内**：

1. 打开 Direct URL
2. 点 **Sign up** 注册你自己的账号（邮箱、密码、名字随便填，邮箱不需要真实可收信）
3. **第一个注册的你就是管理员**

然后立刻关闭注册：

- 左下角头像 → **Admin Panel** → **Settings** → **General**
- 找到 **Enable New Sign Ups**，关掉，保存

> 界面文案随版本略有差异，找不到就在 Admin Panel 里搜 `sign up` 或 `registration`。

---

## 第 6 步：接上模型

Open WebUI 自己不含模型，必须接一个 OpenAI 兼容的接口。两条路：

**A. 用环境变量（省事，重建后不用重配）**

在 Space 页面 → **Settings** → **Variables and secrets** → **New secret**：

| Name | Value |
|---|---|
| `OPENAI_API_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `OPENAI_API_KEY` | 你的 Gemini API Key |

保存后 Space 会自动重启，模型列表里就能看到 Gemini 系列。

**B. 在界面里填**

Admin Panel → **Settings** → **Connections** → OpenAI API 那一栏填 Base URL 和 Key，保存。
缺点是容器重建后会丢，要重填。

> 想用别的服务（DeepSeek、OpenRouter、自建中转）也可以，只要是 OpenAI 兼容格式，
> 把 Base URL 和 Key 换掉即可。

---

## 第 7 步：加一个固定的会话密钥

再回到 **Settings** → **Variables and secrets** → **New secret**：

| Name | Value |
|---|---|
| `WEBUI_SECRET_KEY` | 随手一段 40 位以上的随机字符串 |

不设也能用，但每次容器重建所有人都被踢下线。设了之后登录状态才能扛住重启。

---

## 第 8 步：接回你的小站（可选）

拿到 Direct URL 后，在 **Vercel 项目 → Settings → Environment Variables** 增加：

| Name | Value |
|---|---|
| `OPENWEBUI_PUBLIC_URL` | `https://xxxx-xxxx.hf.space` |

然后重新部署一次。之后访问小站的 `/openwebui` 或首页的「AI 对话」按钮，就会自动
302 跳到你自己的 Open WebUI，不再走站内那个简易对话页。

> 代码里已经做了校验：必须是 https、必须是真实域名、不能是本机地址，否则自动回落
> 到 `/ai.html`。所以填错不会把入口弄坏。

---

## 免费档的三个限制，和怎么绕过

| 限制 | 表现 | 绕过办法 |
|---|---|---|
| 休眠 | 48 小时无人访问后暂停，再开要等 1–2 分钟 | 无法绕过。当「偶尔用」的工具即可 |
| 数据不持久 | 重建后账号、聊天记录、知识库消失 | 配 `DATABASE_URL` 指向自己的 Postgres（见下） |
| 公开 | 任何人能打开登录页 | 已用 `DEFAULT_USER_ROLE=pending` 兜底 + 关闭注册 |

### 进阶：把数据搬到自己的 Supabase

Open WebUI 支持直接连 Postgres。在 Supabase 的 SQL Editor 里先建扩展：

```sql
create extension if not exists vector;
create extension if not exists pg_trgm;
```

然后加 secret：

| Name | Value |
|---|---|
| `DATABASE_URL` | `postgresql://postgres.你的ref:密码@aws-1-us-east-1.pooler.supabase.com:6543/postgres` |

保存重启后，Open WebUI 会自己在库里建表。此后容器怎么重建，数据都在你自己手里。

> 用 6543 的 **Transaction pooler** 端口。注意 Open WebUI 的连接池也会占用连接数，
> 免费档 Supabase 连接数有限，如果报 `too many connections`，把 pooler 的
> `?pgbouncer=true` 或连接数调小。

---

## 排错

| 现象 | 原因 | 处理 |
|---|---|---|
| 一直 `Building` 超过 20 分钟 | 拉镜像慢或失败 | ⋯ → Restart this Space，重试一次 |
| `Runtime error` | 容器起不来 | 看 Logs；多数是端口不是 7860 或镜像拉取失败 |
| 能打开但一直转圈 | 冷启动中 | 等 1–2 分钟，别刷新 |
| 登录后没有模型 | 模型没配 | 回第 6 步 |
| 注册时提示不允许 | 你已经关了注册 | 用之前注册的账号登录，或临时把 `ENABLE_SIGNUP` 改回 true 再重启 |
| 打开网址是 404 | Space 还在构建 / 已暂停 | 回 Space 页面看状态，点 Restart |

---

## 什么时候该换方案

这套只在「想试一次 Open WebUI」时划算。如果出现下面任一情况，就该换：

- 你想让它**一直在线**、打开就能用 → 换便宜 VPS（¥5–15/月）或 Oracle 永久免费 ARM
- 你想在里面**装别的 docker 服务**、SSH 进去改配置 → Spaces 做不到，必须真 VM
- 你想存的东西**比 50 G 多**、或者要长期保留 → B2 / 你自己的盘

换句话说：Spaces 是「试用装」，不是「长期住所」。
