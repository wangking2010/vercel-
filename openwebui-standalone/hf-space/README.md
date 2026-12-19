---
title: Open WebUI
sdk: docker
app_port: 7860
pinned: false
---

# Open WebUI on Hugging Face Spaces

把 Open WebUI 跑在 Hugging Face Spaces 上的最小配置。它只是一个**临时的算力壳**：
负责把界面跑起来，不负责长期保存数据。

## 这个 Space 做了什么

- 基于官方镜像 `ghcr.io/open-webui/open-webui:slim`
- 监听端口改成 Spaces 唯一放行的 `7860`
- 数据目录指向 `/data`（免费档重建时会被清空）

## 必须知道的三件事

1. **会休眠**：48 小时无人访问即暂停，下次打开需要 1–2 分钟冷启动。
2. **数据不持久**：免费档没有持久盘，容器重建后账号与聊天记录回到初始状态。
   要长期用，请在 Settings 里配置 `DATABASE_URL` 指向自己的 Postgres。
3. **默认公开**：免费账号无法创建 private Space，任何人拿到网址都能看到你的登录页。
   所以 `DEFAULT_USER_ROLE=pending` —— 陌生人注册后只是「待审批」，无法使用模型。

## 建议在 Settings → Variables and secrets 中添加

| 名称 | 说明 |
|---|---|
| `WEBUI_SECRET_KEY` | 固定一段随机长字符串（secret），否则每次重建都会把所有人踢下线 |
| `DATABASE_URL` | 可选。填自己的 Postgres 连接串，数据就不再随容器消失 |

## 部署完成后

打开 Settings 里的 Direct URL，用它作为小站的 `OPENWEBUI_PUBLIC_URL` 即可。

完整步骤见本地 `openwebui-standalone/部署到 HuggingFace-Spaces.md`，
那份文件只供自己看，**不需要上传到 Space**。
