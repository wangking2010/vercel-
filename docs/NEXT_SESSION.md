# NEXT SESSION · 极简交接

> 更新：2026-12-19。批次 01～04 已完成并推送到 `origin/feature/vibe-usage`。下一批 05。细节见 `PHASE_01_PROGRESS.md`、`QWWQ_PHASE_01.md`。

## 工作区

- 主项目：`F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website`；分支 `feature/vibe-usage`，已提交并推送，未部署。
- 价格：`api/_lib/pricing.js`（解析/换算/快照）+ `pricing-catalog.mjs`（2235 条内置价，LiteLLM 2026-12-19 快照，USD/CNY）。匹配优先级：站长覆盖 → 环境变量 `AI_PRICES_CNY` → 内置目录 → 渠道默认 → 未知。汇率 `AI_USD_CNY`（默认 7.2）。
- 端点（都挂在 `api/chat.js`，Vercel 函数额度紧张）：`?prices=1` 站长价格 CRUD（GET 内置+覆盖，POST 保存/删除）；`?stats=1` 后端全量费用统计；`?usage=1&limit=N` 明细（≤1000）。
- 页面：`usage.html` + `assets/usage.js|css`，入口已加到 `nav.js` 工具组。普通用户看自己，站长可切全站并管理价格。
- 审计：`api/_lib/usage.js` 的 meter 用 `access.pricing` 回调计价；价格快照写入 `price_snapshot`，`cost_cny_pico` 为万亿分之一元的整数字符串（1e12 pico = 1 元）；汇总必须转 BigInt。
- 原始价目抓取脚本在 `F:/2026_11_29_22-58-53/_extract_prices.mjs`，源数据 LiteLLM 原始库；如需更新价格重跑脚本并转成 `.mjs` 模块。

## 下次从批次 05 开始

1. 按 `QWWQ_PHASE_01.md` A05～A08：功能分类（chat/vibe/image/tts 等由服务端识别）、用户预算额度、权限、审计专表与数据库迁移。
2. 当前审计仍在 `mb_meta`，`stats=1` 每次分页拉全量；批次 05 应迁到专表并做索引/聚合，避免大数据量性能问题。

## 回归

```bash
npm --prefix "F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website" test
git -C "F:/2026_11_29_22-58-53/QWWQ/01-小站主项目/my-website" -c core.whitespace=cr-at-eol diff --check
node --check "F:/2026_11_29_22-58-53/qwwq-link/studio.js"
```

结果：Node 59 / 记忆宝 101 / B2 本地模拟 83 通过；本机浏览器模拟数据实测费用中心渲染通过。线上账单核对、线上数据库、客户端重打包未做。

不覆盖未提交修改；软件/依赖放 D 盘；未经授权不调用付费模型、不改线上库、不推送、不部署。
