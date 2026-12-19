/* ============================================================
   文件索引 + 对象存储（对应固件 firmware/main/storage.c 的对外行为）

   数据库只存元数据（路径、大小、时间），文件本体放在 Supabase Storage
   的私有桶里。所有读写都必须先过 policy / acl 判定。
   ============================================================ */

import { select, insert, update, remove, newStorage, storagePut, storageGet, storageHead, storageDelete, storageCopy, count } from "./supa.js";
import { nameOf, parentOf, pathValid, joinPath, mime, lowerPath, pathWithin } from "./policy.js";

export const ROOT_DIRS = ["/shared", "/users"];
const HIDDEN = /^\.mb-|^\.memory-/i;

export async function statRow(path) {
  if (!pathValid(path)) return null;
  const rows = await select(
    "mb_files",
    `path=eq.${encodeURIComponent(path)}&select=*`
  );
  return rows?.[0] || null;
}

export async function pathExists(path) {
  return !!(await statRow(path));
}

/** 目录列表：目录在前、按名称排序，和 SD 卡上的顺序一致 */
export async function listDir(path, offset = 0, limit = 100) {
  if (!(await statRow(path))) return null;
  const filter = `parent=eq.${encodeURIComponent(path)}`;
  const rows = await select(
    "mb_files",
    `${filter}&select=name,is_dir,size&order=is_dir.desc,name.asc&offset=${offset}&limit=${limit + 1}`
  );
  const all = (rows || []).filter(row => !HIDDEN.test(row.name));
  const page = all.slice(0, limit);
  return {
    entries: page.map(row => ({
      name: row.name,
      directory: !!row.is_dir,
      size: String(row.size || 0)
    })),
    more: all.length > limit,
    nextOffset: offset + page.length
  };
}

export async function ensureDir(path, { claimable = false } = {}) {
  if (!pathValid(path)) return false;
  const existing = await statRow(path);
  if (existing) return true;
  if (path !== "/") {
    const parent = parentOf(path);
    if (!(await statRow(parent))) await ensureDir(parent);
  }
  await insert(
    "mb_files",
    {
      path,
      parent: path === "/" ? null : parentOf(path),
      name: path === "/" ? "/" : nameOf(path),
      is_dir: true,
      size: 0
    },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  ).catch(() => {});
  return true;
}

/** 初始化项目目录（管理员“修复项目目录”按钮 / 首次启动） */
export async function provision() {
  for (const dir of ROOT_DIRS) await ensureDir(dir);
  return true;
}

export async function createUserDir(name) {
  await ensureDir(`/users/${name}`);
}

export async function mkdir(path) {
  if (await statRow(path)) return { error: "目录已存在" };
  await ensureDir(parentOf(path));
  await insert("mb_files", {
    path,
    parent: parentOf(path),
    name: nameOf(path),
    is_dir: true,
    size: 0
  });
  return {};
}

export async function writeBytes(path, buffer, { create = false, contentType, owner } = {}) {
  const existing = await statRow(path);
  if (existing?.is_dir) return { error: "同名目录已存在" };
  if (create && existing) return { error: "文件已存在" };
  await ensureDir(parentOf(path));
  if (existing && !existing.storage) return { error: "旧文件受保护，请另存新文件" };
  const storage = newStorage(path, owner);
  await storagePut(path, buffer, contentType || mime(path), storage);
  const row = {
    path,
    parent: parentOf(path),
    name: nameOf(path),
    is_dir: false,
    size: buffer.length,
    storage,
    mtime: new Date().toISOString()
  };
  await insert("mb_files", row, {
    prefer: create ? "return=minimal" : "resolution=merge-duplicates,return=minimal"
  });
  return {};
}

/** 直传完成后只登记元数据（文件本体已在对象存储里，不再经过云函数） */
export async function registerFile(path, size, storage, { create = false } = {}) {
  await ensureDir(parentOf(path));
  await insert(
    "mb_files",
    {
      path,
      parent: parentOf(path),
      name: nameOf(path),
      is_dir: false,
      size: Number(size) || 0,
      storage,
      mtime: new Date().toISOString()
    },
    { prefer: create ? "return=minimal" : "resolution=merge-duplicates,return=minimal" }
  );
  return {};
}

export async function readText(path, limit = 1 << 20) {
  const row = await statRow(path);
  if (!row || row.is_dir) return null;
  const upstream = await storageGet(path, undefined, row.storage);
  if (!upstream.ok) return null;
  const buffer = Buffer.from(await upstream.arrayBuffer());
  return buffer.subarray(0, limit);
}

export async function removeTree(path) {
  const rows = await select("mb_files", "select=*&limit=10000");
  const targets = (rows || []).filter(
    row => row.path === path || row.path.startsWith(path + "/")
  );
  if (!targets.length) return { error: "路径不存在" };
  if (targets.some(row => !row.is_dir && !row.storage)) return { error: "目录含受保护的旧文件，不能删除" };
  const objects = targets.filter(row => !row.is_dir);
  await storageDelete(objects.map(row => row.path), objects.map(row => row.storage));
  for (const row of targets.sort((a, b) => b.path.length - a.path.length)) {
    await remove("mb_files", `path=eq.${encodeURIComponent(row.path)}`);
  }
  return { removed: targets.length };
}

/** 单个文件复制（附件分享、普通“复制到…”都走这里） */
export async function copyFile(from, to) {
  const row = await statRow(from);
  if (!row) return { error: "源文件不存在" };
  if (row.is_dir) return copyTree(from, to);
  if (await statRow(to)) return { error: "目标已存在" };
  await ensureDir(parentOf(to));
  const storage = newStorage(to);
  await storageCopy(from, to, row.storage, storage);
  await insert(
    "mb_files",
    {
      path: to,
      parent: parentOf(to),
      name: nameOf(to),
      is_dir: false,
      size: Number(row.size) || 0,
      storage,
      mtime: new Date().toISOString()
    },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
  return {};
}

/** 递归复制；overwrite=false 时目标已存在要报错（前端会弹“创建副本/覆盖”） */
export async function copyTree(from, to, { overwrite = false } = {}) {
  const rows = await select("mb_files", "select=*&limit=10000");
  const targets = (rows || [])
    .filter(row => row.path === from || row.path.startsWith(from + "/"))
    .sort((a, b) => a.path.length - b.path.length);
  if (!targets.length) return { error: "源文件不存在" };
  if ((await statRow(to)) && !overwrite) return { error: "目标已存在" };
  let copied = 0;
  for (const row of targets) {
    const target = to + row.path.slice(from.length);
    if (row.is_dir) {
      await ensureDir(target);
      continue;
    }
    await ensureDir(parentOf(target));
    const existing = await statRow(target);
    if (existing && !existing.storage) return { error: "旧文件受保护，请另存新文件" };
    const storage = newStorage(target);
    await storageCopy(row.path, target, row.storage, storage);
    await insert(
      "mb_files",
      {
        path: target,
        parent: parentOf(target),
        name: nameOf(target),
        is_dir: false,
        size: Number(row.size) || 0,
        storage,
        mtime: new Date().toISOString()
      },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    copied++;
  }
  return { copied };
}

export async function moveTree(from, to) {
  if (pathWithin(lowerPath(to), lowerPath(from))) return { error: "不能移动到自身内部" };
  if (await statRow(to)) return { error: "目标已存在" };
  const rows = await select("mb_files", "select=*&limit=10000");
  const targets = (rows || []).filter(row => row.path === from || row.path.startsWith(from + "/"));
  if (!targets.length) return { error: "源文件不存在" };
  if (targets.some(row => !row.is_dir && !row.storage)) return { error: "旧文件受保护，不能移动" };
  await ensureDir(parentOf(to));
  for (const row of targets.sort((a, b) => a.path.length - b.path.length)) {
    const target = to + row.path.slice(from.length);
    await update("mb_files", `path=eq.${encodeURIComponent(row.path)}`, { path: target, parent: parentOf(target), name: nameOf(target) });
  }
  return {};
}

/** 文件大小（Range 解析要用真实大小） */
export async function sizeOf(path, row) {
  if (row && !row.is_dir) return Number(row.size) || 0;
  const head = await storageHead(path);
  return Number(head.headers.get("content-length") || 0);
}

export async function totalUsed() {
  const rows = await select("mb_files", "select=size&is_dir=eq.false&limit=10000");
  return (rows || []).reduce((sum, row) => sum + Number(row.size || 0), 0);
}

/** 文件空间分布：按顶层目录汇总 */
export async function usage() {
  const rows = await select("mb_files", "select=path,size&is_dir=eq.false&limit=10000");
  const groups = new Map();
  for (const row of rows || []) {
    const parts = String(row.path).split("/").filter(Boolean);
    const key = "/" + (parts[0] || "");
    groups.set(key, (groups.get(key) || 0) + Number(row.size || 0));
  }
  return {
    scanning: false,
    groups: [...groups.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([path, bytes]) => ({ path, bytes }))
  };
}

export async function fileCount() {
  return count("mb_files", "is_dir=eq.false");
}

export async function ensureParents(path) {
  let current = parentOf(path);
  const chain = [];
  while (current && current !== "/") {
    chain.push(current);
    current = parentOf(current);
  }
  for (const dir of chain.reverse()) await ensureDir(dir);
}

export { joinPath };
