# GitHub Models 接入说明

小站现在有两个模型来源，在 `ai.html` 右下角的下拉框里切换。

| 选项 | 上游 | Key 从哪来 |
|---|---|---|
| 默认 | `AI_BASE_URL`，没配就是 Google Gemini 官方 | `AI_API_KEY`，或用户在「个人界面」自己存的 |
| GitHub 免费 | `https://models.github.ai/inference` | `AI_API_KEY_GITHUB`，或用户在「个人界面」存的 PAT |

## 一、配 Key（二选一）

**A. Vercel 环境变量（全站共用，推荐）**

在 Vercel 项目 → Settings → Environment Variables 加：

```
AI_API_KEY_GITHUB = ghp_xxx        # 或 github_pat_xxx，勾 models:read
```

加完要 Redeploy 一次才生效。

**B. 不重新部署的办法**

在站点「个人界面」的 AI 密钥里存这个 PAT。服务端只认 `ghp_` / `github_pat_` 开头的值，
不会把 Gemini 的 Key 误当成 GitHub Key 用。缺点是只有存它的那个账号能用。

## 二、模型名

GitHub Models 的模型 ID **必须带厂商前缀**，裸名会被判非法：

- `openai/gpt-4o-mini`（默认，最省额度）
- `openai/gpt-4.1-mini`
- `openai/o4-mini`

输入框留空时，服务端按来源自动取默认：GitHub 是 `openai/gpt-4o-mini`，
Gemini 是 `gemini-flash-latest`。两个来源的模型名分别存在
`localStorage` 的 `ai_model_pref:github` / `ai_model_pref:default`，互不干扰。

## 三、额度与失败处理

- 免费层约 **15 次/分钟、150 次/天**，单请求 8K 输入 / 4K 输出。
- 遇到 429 会立刻停手，不再拿别的模型去撞（`api/chat.js` 里的省额度原则）。
- GitHub 这条链**不做** Gemini 那套 `flash` 模型探测，省掉一轮无意义请求。

## 四、安全

- PAT 只在服务端使用，前端只发 `provider: "github"`，Key 永不出服务器。
- `provider` 是白名单：只认 `github`，写别的名字一律回落默认接口，
  防止前端传个任意 base_url 就把服务器 Key 带去别处。
