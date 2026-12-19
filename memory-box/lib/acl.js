/* ============================================================
   目录/文件级授权（对应固件 firmware/main/file_access.c）

   规则：
   - 私有目录 /users/<name> 天生属于该账号，不看 ACL
   - 共享区/其它目录靠 ACL 文档：owner + grants 列表
   - 权限沿父目录向上继承（父目录给了权限，子文件就跟着有）
   ============================================================ */

import { select, insert, remove, update } from "./supa.js";
import { ACTION, fileAllowed, pathValid, pathWithin, lowerPath } from "./policy.js";
import { listUsers } from "./auth.js";

export async function getAcl(path) {
  const rows = await select("mb_acl", `path=eq.${encodeURIComponent(path)}&select=*`);
  const row = rows?.[0];
  if (!row) return null;
  return { path: row.path, owner: row.owner || "", grants: row.grants || [] };
}

/** 与固件 access_file 完全一致的判定顺序 */
export async function accessFile(id, path, action) {
  const name = id?.name || "";
  const admin = !!id?.admin;
  const advanced = !!id?.advanced;
  if (fileAllowed(name, admin, advanced, path, action)) return true;
  if (!id || !id.name || action === ACTION.READ) return false;
  if (!fileAllowed(name, admin, advanced, path, ACTION.READ)) return false;
  // 向上找 owner / grants
  let parent = path;
  for (;;) {
    const record = await getAcl(parent);
    if (record && (record.owner === id.profile || record.grants.includes(id.profile))) return true;
    const index = parent.lastIndexOf("/");
    if (index <= 0) return false;
    parent = parent.slice(0, index);
  }
}

function withinTree(recordPath, root) {
  return recordPath === root || recordPath.startsWith(root + "/");
}

async function allAcl() {
  return (await select("mb_acl", "select=*&limit=5000")) || [];
}

/** 认领一个路径：清掉子孙的旧档案，只写 owner */
export async function accessClaim(id, path) {
  if (!id || !pathValid(path)) return false;
  const records = await allAcl();
  for (const record of records.filter(item => withinTree(item.path, path))) {
    await remove("mb_acl", `path=eq.${encodeURIComponent(record.path)}`);
  }
  await insert(
    "mb_acl",
    { path, owner: id.profile, grants: [] },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
  return true;
}

export async function accessTreeClear(path) {
  if (!pathValid(path)) return false;
  const records = await allAcl();
  for (const record of records.filter(item => withinTree(item.path, path))) {
    await remove("mb_acl", `path=eq.${encodeURIComponent(record.path)}`);
  }
  return true;
}

export async function accessRelocate(from, to) {
  if (!pathValid(from) || (to && !pathValid(to))) return false;
  if (!to) return accessTreeClear(from);
  const records = (await allAcl()).filter(item => withinTree(item.path, from));
  for (const record of records) {
    const suffix = record.path.slice(from.length);
    const destination = to === "/" && suffix.startsWith("/") ? suffix.slice(1) : to + suffix;
    await insert(
      "mb_acl",
      { path: destination, owner: record.owner, grants: record.grants || [] },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
  }
  for (const record of records) {
    await remove("mb_acl", `path=eq.${encodeURIComponent(record.path)}`);
  }
  return true;
}

/** 维护后台的“移动、编辑与删除权限”对话框 */
export async function accessRights(id, path) {
  if (!id?.admin || !pathValid(path) || pathWithin(lowerPath(path), "/users")) return null;
  const record = (await getAcl(path)) || { path, owner: "", grants: [] };
  const users = await listUsers();
  const eligible = [];
  for (const user of users) {
    if (user.admin) continue;
    if (fileAllowed(user.name, false, user.advanced, path, ACTION.READ)) {
      eligible.push({ name: user.name, profile: user.profile, advanced: user.advanced });
    }
  }
  return { path, owner: record.owner, grants: record.grants, eligible };
}

export async function accessSet(id, path, names) {
  if (!id?.admin || !pathValid(path) || pathWithin(lowerPath(path), "/users")) return false;
  if (!Array.isArray(names) || names.length > 32) return false;
  const users = await listUsers();
  const grants = [];
  for (const name of names) {
    const user = users.find(item => item.name === name);
    if (!user) return false;
    grants.push(user.profile);
  }
  await insert(
    "mb_acl",
    { path, owner: (await getAcl(path))?.owner || "", grants },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
  return true;
}

export { update };
