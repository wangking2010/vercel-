# NEXT SESSION · 极简交接

> 更新：2026-12-19。批次 01～03 已完成，下一批 04。细节见 `PHASE_01_PROGRESS.md`、`QWWQ_PHASE_01.md`。

## 工作区

- 主项目：`F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website`；`feature/vibe-usage @ c6c45f9`，原有未提交修改保留，本批同样未提交。
- 计量：`api/chat.js`、`api/_lib/usage.js`、`memory-box/lib/supa.js`。每次对话 POST 创建尝试 ID，同次聊天共享请求 ID，回退与兼容重试计入 `X-Attempts`。只有真实对话 POST 记账，目录探测不计。
- 数据：复用 `mb_meta` 的 `chatmeter:v1:` 键；新记录 `schema_version: 2` 并保留旧字段。读接口仍按账号隔离；全站仅站长。缺用量或价格记 `null`；`cost_cny_pico` 是万亿分之一元的整数字符串，汇总时转整数；`cny` 为兼容展示字段。
- 画布：`ai.html`、`assets/vibe.js`；本机模拟数据验证历史源码、隔离渲染和用量弹窗。`qwwq-link/studio.js` 仅检查语法，本批没有改客户端。

## 下次从批次 04 开始

1. 按 `QWWQ_PHASE_01.md` 的 A03～A04 开发站长价格设置、费用汇总和查询。
2. 沿用实际模型、价格快照和整数费用；旧记录兼容读取，未知费用不并入已知金额。数据库专表与迁移归批次 05，不改线上库。

## 回归

```bash
npm --prefix "F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website" test
git -C "F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website" -c core.whitespace=cr-at-eol diff --check
node --check "F:/2026_11_29_22-58-53/qwwq-link/studio.js"
```

结果：Node 52 / 记忆宝 101 / B2 本地模拟 83 通过。线上账单、线上数据库、客户端重打包未验证。

不覆盖既有未提交修改；软件和新增依赖放 D 盘；未经授权不调用付费模型、不改线上数据库、不推送、不部署、不重打包。
