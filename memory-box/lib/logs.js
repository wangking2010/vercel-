/* ============================================================
   启动日志 —— 对应固件 /.memory-system/logs
   服务器版按天归档，管理员在维护后台能看到“日志列表 + 内容”。
   ============================================================ */

import { select, insert, remove } from "./supa.js";

export async function log(kind, detail = "") {
  try {
    await insert("mb_logs", { kind: String(kind).slice(0, 64), detail: String(detail).slice(0, 200) });
  } catch (_) {
    // 日志失败不能影响主流程
  }
}

const day = iso => String(iso).slice(0, 10);

/** 目录式列表，字段与 /api/list 的条目一致，前端直接复用 */
export async function logEntries() {
  const rows = await select("mb_logs", "select=at&order=at.desc&limit=2000");
  const counts = new Map();
  for (const row of rows || []) counts.set(day(row.at), (counts.get(day(row.at)) || 0) + 1);
  return {
    entries: [...counts.entries()]
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([date, n]) => ({ name: `${date}.log`, directory: false, size: String(n * 64) })),
    more: false,
    nextOffset: counts.size
  };
}

export async function logText(name) {
  const date = String(name).replace(/\.log$/i, "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const rows = await select(
    "mb_logs",
    `at=gte.${date}T00:00:00Z&at=lt.${date}T23:59:59.999Z&select=at,kind,detail&order=at.asc&limit=2000`
  );
  return (rows || [])
    .map(row => `${row.at}  ${row.kind}  ${row.detail || ""}`.trim())
    .join("\n");
}

export async function pruneLogs(days = 90) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  await remove("mb_logs", `at=lt.${cutoff}`);
}
