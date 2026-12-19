/* ============================================================
   合并入口：check（配置体检）/ wake（唤醒 Open WebUI）/ gamecloud（游戏云存档）
   三个小接口共用这一个函数，避免触发 Vercel 免费版 12 个函数上限。
   实际逻辑分别在 api/_lib/check.js / wake.js / gamecloud.js。

   vercel.json 里的 rewrite：
   - /api/check            → /api/ops?__p=check
   - /api/wake             → /api/ops?__p=wake
   - /api/gamecloud/:action → /api/ops?__p=gamecloud/:action
   ============================================================ */

import check from "./_lib/check.js";
import relics from "./_lib/relics.js";
import wake from "./_lib/wake.js";
import gamecloud from "./_lib/gamecloud.js";

export default async function handler(req, res) {
  const url = new URL(req.url, "http://local");
  const p = url.searchParams.get("__p") || "";

  if (p === "relics") return relics(req, res);
  if (p === "check") return check(req, res);
  if (p === "wake") return wake(req, res);
  if (p.startsWith("gamecloud")) {
    // gamecloud 内部按自己 url 里的 __p 分支，还原成它的子操作名
    req.url = "/api/gamecloud?__p=" + encodeURIComponent(p.slice("gamecloud".length).replace(/^\//, ""));
    return gamecloud(req, res);
  }
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify({ error: "未知操作" }));
}
