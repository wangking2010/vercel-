/* ============================================================
   镇中记忆宝 API 入口（挂在 /api/mb/*）

   实现放在 memory-box/api/[...route].js，这里只做一层转发：
   - 前端请求 /api/mb/session → 本函数 → 内部按 /api/session 处理
   - 小站自己的 /api/chat、/api/sb/* 完全不受影响
   ============================================================ */

export { default } from "../../memory-box/api/[...route].js";
