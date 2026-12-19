# Open WebUI 入口与自动唤醒

## 一、现在两条入口各自是什么

| 路径 | 是什么 | 什么时候用 |
|---|---|---|
| `/openwebui`（导航里的「AI 对话」） | **唤醒门**：先查码空间状态，睡着就叫醒，醒了才跳过去 | 平时从站内点进来 |
| `/ai` | **站内 AI 页**：不依赖 Codespace，用 Vercel 函数直连模型 | Codespace 停机/额度用完时的兜底 |

`/ai` 打开时会先问一次 `/api/wake`：**只在线时才自动跳转**。休眠状态不会把你扔到一个 502
页面上，而是留在站内页，提示你去「AI 对话」唤醒。

## 二、要配的三个环境变量（Vercel → Settings → Environment Variables）

```
OPENWEBUI_PUBLIC_URL = https://<码空间名>-8080.app.github.dev
CODESPACES_TOKEN     = ghp_xxx        # classic PAT，勾 codespace 权限
CODESPACE_NAME       = <码空间名>      # 可选，不填就从地址里推
```

- 码空间名就是域名里 `-8080.app.github.dev` 前面那一段，例如
  `https://cautious-parakeet-9v6x55x6xq3pv-8080.app.github.dev` → `cautious-parakeet-9v6x55x6xq3pv`。
- **Codespace 的 8080 端口要设为 Public**，否则外人打不开，Vercel 用户只会看到 401。
- 令牌只存在服务端，前端只拿到 `{state, url}`；`CODESPACES_TOKEN` 绝不进浏览器。

## 三、唤醒流程

```
打开 /openwebui
  → GET /api/wake
      → 查 GitHub：GET /user/codespaces/{name}
          state=Available  → running，前端 3 秒倒计时后跳转
          state=Shutdown   → POST /user/codespaces/{name}/start，返回 starting
      → 前端每 4 秒重问一次，最长等 150 秒
```

细节：

- **不在全站偷偷唤醒**。只有真的点开这个入口才发 start，否则每个访客都会烧掉一截核时。
- **启动节流**：同一实例 20 秒内不重复发 start，防止一个人连点五次。
- 没有令牌时返回 `state: "unknown"`，前端直接赌一把跳过去，打不开再退回站内页。

## 四、额度账

免费账号 120 核时/月，2 核机型约 60 小时。唤醒一次消耗的是「运行时长」而不是次数，
所以睡着的码空间是 0 消耗，但一次唤醒后要记得让它自己睡回去（闲置 30 分钟自动停）。

如果一天有几十个人点进来，每次都要等 1～2 分钟启动，体验会很差，核时也撑不住——
那种量级就该换到常驻主机，而不是拿 Codespace 顶。
