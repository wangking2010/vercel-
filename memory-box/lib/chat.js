/* ============================================================
   聊天室（对应固件 firmware/main/chat.c + chat_store.c + transfers.c 的分享部分）

   会话房间名沿用固件规则：两个人按 profile 字典序拼成 "a_b"，全员群固定 "group"。
   消息序号用「房间内自增 seq」，所以前端拿到的 id 仍然是 1,2,3…，
   “加载更早消息”“引用第 N 条”“撤回第 N 条” 的行为和 SD 卡版完全一样。
   ============================================================ */

import { select, insert, remove, update, count } from "./supa.js";
import { pathValid, pathWithin, nameOf } from "./policy.js";
import { listUsers, getUser } from "./auth.js";

const GROUP = "group";
const MAX_TEXT = 1920;
const MAX_CHARS = 480;

const str = (object, key) => (typeof object?.[key] === "string" ? object[key] : "");
const num = (object, key) => (Number.isSafeInteger(Number(object?.[key])) ? Number(object[key]) : 0);
const failure = message => ({ error: message });

export function roomOf(self, other) {
  if (!other || other === GROUP) return GROUP;
  return self < other ? `${self}_${other}` : `${other}_${self}`;
}

export async function nicknameOf(profile, fallback) {
  if (!profile) return fallback;
  const rows = await select("mb_nick", `profile=eq.${encodeURIComponent(profile)}&select=name`);
  return rows?.[0]?.name || fallback;
}

async function relation(room) {
  const rows = await select("mb_rooms", `room=eq.${encodeURIComponent(room)}&select=*`);
  return rows?.[0] || null;
}

function maySend(id, room, friend) {
  return !!id.admin || room === GROUP || friend?.status === "accepted";
}

async function roomStats(room) {
  const lastRows = await select("mb_chat", `room=eq.${encodeURIComponent(room)}&select=seq&order=seq.desc&limit=1`);
  const total = await count("mb_chat", `room=eq.${encodeURIComponent(room)}&select=seq`);
  return { last: Number(lastRows?.[0]?.seq || 0), total };
}

async function unreadCount(room, seen, profile) {
  return count(
    "mb_chat",
    `room=eq.${encodeURIComponent(room)}&seq=gt.${seen}&profile=neq.${encodeURIComponent(profile)}&select=seq`
  );
}

function publicMessage(row) {
  if (!row) return null;
  const created = row.at ? new Date(row.at).getTime() : Date.now();
  const message = {
    id: Number(row.seq),
    user: row.user_name,
    profile: row.profile,
    text: row.text || "",
    nonce: row.nonce || "",
    displayName: row.display_name || row.user_name,
    ageSeconds: Math.max(0, Math.floor((Date.now() - (Number.isFinite(created) ? created : Date.now())) / 1000))
  };
  if (row.event) {
    message.event = row.event;
    if (row.target) message.target = Number(row.target);
  }
  if (row.file) {
    message.file = row.file;
    message.size = Number(row.size || 0);
  }
  if (row.reply) message.reply = Number(row.reply);
  if (row.recalled) {
    message.text = "消息已撤回";
    message.recalled = true;
    delete message.file;
    delete message.size;
    delete message.reply;
  }
  return message;
}

/** 未读游标 */
async function readCursor(profile, room) {
  const rows = await select(
    "mb_read",
    `profile=eq.${encodeURIComponent(profile)}&room=eq.${encodeURIComponent(room)}&select=seen`
  );
  return Number(rows?.[0]?.seen || 0);
}

async function setReadCursor(profile, room, seen) {
  await insert(
    "mb_read",
    { profile, room, seen },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
}

/** 通讯录 + 会话列表（前端聊天气泡上的红点数量就来自这里） */
export async function summary(id) {
  const users = await listUsers();
  const self = id.profile;
  const nickname = await nicknameOf(self, id.name);
  const contacts = [];
  const rooms = [];
  let requests = 0;
  let total = 0;

  const groupCount = await roomStats(GROUP);
  const groupSeen = await readCursor(self, GROUP);
  const groupUnread = await unreadCount(GROUP, groupSeen, self);
  total += groupUnread;
  const groupLast = groupCount.last
    ? (await select("mb_chat", `room=eq.group&seq=eq.${groupCount.last}&select=*`))?.[0]
    : null;
  rooms.push({
    peer: GROUP,
    title: "全员大群",
    profile: GROUP,
    last: groupCount.last,
    unread: groupUnread,
    canSend: true,
    ...(groupLast ? { preview: publicMessage(groupLast) } : {})
  });

  for (const user of users) {
    if (user.disabled || user.name === id.name) continue;
    const room = roomOf(self, user.profile);
    const displayName = await nicknameOf(user.profile, user.name);
    const friend = await relation(room);
    const status = friend?.status || "";
    const accepted = status === "accepted";
    const incoming = status === "pending" && friend.from_profile !== self;
    if (incoming) requests++;
    contacts.push({
      user: user.name,
      displayName,
      profile: user.profile,
      status: accepted ? "friend" : status === "pending" ? (incoming ? "incoming" : "outgoing") : "none",
      canSend: maySend(id, room, friend)
    });
    const stats = await roomStats(room);
    if (!(accepted || stats.total || id.admin)) continue;
    let seen = await readCursor(self, room);
    if (seen > stats.last) seen = stats.last;
    const unread = await unreadCount(room, seen, self);
    total += unread;
    const last = stats.last
      ? (await select("mb_chat", `room=eq.${encodeURIComponent(room)}&seq=eq.${stats.last}&select=*`))?.[0]
      : null;
    rooms.push({
      peer: user.name,
      title: displayName,
      profile: user.profile,
      last: stats.last,
      unread,
      canSend: maySend(id, room, friend),
      ...(last ? { preview: publicMessage(last) } : {})
    });
  }

  return { nickname, contacts, rooms, unread: total, requests };
}

/** 拉取一页消息 */
export async function getMessages(id, peer, before = 0, after = 0) {
  const other = peer && peer !== GROUP ? (await getUser(peer))?.profile : "";
  if (peer && peer !== GROUP && (!other || peer === id.name)) return failure("会话不存在");
  const room = peer && peer !== GROUP ? roomOf(id.profile, other) : GROUP;
  const stats = await roomStats(room);
  if (!stats.total) {
    const friend = room === GROUP ? {} : await relation(room);
    return { messages: [], first: 1, last: 0, canSend: maySend(id, room, friend) };
  }
  let end = before && before <= stats.last ? before - 1 : stats.last;
  let start = end > 30 ? end - 29 : 1;
  if (after) {
    start = after + 1;
    if (end >= start + 30) end = start + 29;
  }
  const rows =
    end >= start
      ? await select(
          "mb_chat",
          `room=eq.${encodeURIComponent(room)}&seq=gte.${start}&seq=lte.${end}&select=*&order=seq.asc&limit=60`
        )
      : [];
  const friend = await relation(room);
  return {
    messages: (rows || []).map(publicMessage).filter(Boolean),
    last: stats.last,
    first: start,
    canSend: room === GROUP ? true : !!(friend && maySend(id, room, friend))
  };
}

async function nextSeq(room) {
  const stats = await roomStats(room);
  return stats.last + 1;
}

async function append(room, row) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const seq = await nextSeq(room);
    try {
      const rows = await insert("mb_chat", { ...row, room, seq });
      return Number(rows?.[0]?.seq || seq);
    } catch (error) {
      if (!/duplicate key|23505/i.test(String(error.detail || error.message))) throw error;
    }
  }
  throw new Error("聊天记录写入冲突，请重试");
}

function validNonce(value) {
  return /^[0-9a-f]{32}$/i.test(String(value || ""));
}

function validNickname(value) {
  const text = String(value || "");
  if (!text || Buffer.byteLength(text) > 96) return false;
  if (/[\u0000-\u001f\u007f]/.test(text)) return false;
  const chars = [...text].length;
  return chars >= 1 && chars <= 24;
}

/** 分享/接收附件时校验消息里的文件是否属于该会话 */
export async function attachment(id, peer, messageSeat) {
  const other = peer && peer !== GROUP ? (await getUser(peer))?.profile : "";
  const room = peer && peer !== GROUP ? roomOf(id.profile, other) : GROUP;
  if (!room) return null;
  const rows = await select(
    "mb_chat",
    `room=eq.${encodeURIComponent(room)}&seq=eq.${Number(messageSeat) || 0}&select=*`
  );
  const row = rows?.[0];
  if (!row || !row.stored || row.recalled) return null;
  return { room, source: row.stored, name: row.file || nameOf(row.stored), size: Number(row.size || 0) };
}

export async function action(id, input) {
  const kind = str(input, "action");
  const peer = str(input, "peer");
  const other = peer && peer !== GROUP ? (await getUser(peer))?.profile : "";
  if (peer && peer !== GROUP && (!other || peer === id.name)) return failure("会话不存在");
  const room = peer && peer !== GROUP ? roomOf(id.profile, other) : GROUP;
  const self = id.profile;

  if (kind === "nickname") {
    const value = str(input, "name");
    if (!validNickname(value)) return failure("昵称需为 1–24 个字，不能包含控制字符");
    await insert(
      "mb_nick",
      { profile: self, name: value },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    return {};
  }

  if (kind === "request" || kind === "accept" || kind === "reject") {
    if (room === GROUP) return failure("大群不需要添加好友");
    const friend = await relation(room);
    const status = friend?.status || "";
    if (kind === "request") {
      if (status !== "accepted" && status !== "pending") {
        await insert(
          "mb_rooms",
          { room, from_profile: self, to_profile: other, status: "pending", updated_at: new Date().toISOString() },
          { prefer: "resolution=merge-duplicates,return=minimal" }
        );
      }
      return {};
    }
    if (status !== "pending" || friend?.from_profile === self) return failure("没有可审核的好友申请");
    await insert(
      "mb_rooms",
      {
        room,
        from_profile: friend.from_profile,
        to_profile: friend.to_profile,
        status: kind === "accept" ? "accepted" : "rejected",
        updated_at: new Date().toISOString()
      },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    return {};
  }

  if (kind === "read") {
    const stats = await roomStats(room);
    const seen = Math.min(num(input, "id"), stats.last);
    const current = await readCursor(self, room);
    if (seen > current) await setReadCursor(self, room, seen);
    return {};
  }

  if (kind === "recall") {
    const target = num(input, "id");
    const rows = await select("mb_chat", `room=eq.${encodeURIComponent(room)}&seq=eq.${target}&select=*`);
    const original = rows?.[0];
    if (!original || original.profile !== self || original.event) return failure("只能撤回自己的普通消息");
    await update("mb_chat", `room=eq.${encodeURIComponent(room)}&seq=eq.${target}`, { recalled: true });
    await append(room, {
      profile: self,
      user_name: id.name,
      display_name: await nicknameOf(self, id.name),
      event: "recall",
      target,
      nonce: String(target).padStart(32, "0"),
      text: ""
    });
    return {};
  }

  if (kind === "send") {
    const friend = await relation(room);
    if (!maySend(id, room, friend)) return failure("请先申请好友并等待对方同意");
    const text = str(input, "text");
    const nonce = str(input, "nonce");
    const stored = str(input, "stored");
    if (!validNonce(nonce) || Buffer.byteLength(text) > MAX_TEXT || (!text && !stored)) {
      return failure("消息内容或标识无效");
    }
    if ([...text].length > MAX_CHARS) return failure("消息最多 480 字");
    let reply = num(input, "reply");
    if (reply) {
      const quoted = await select(
        "mb_chat",
        `room=eq.${encodeURIComponent(room)}&seq=eq.${reply}&select=seq,event`
      );
      if (!quoted?.[0] || quoted[0].event) return failure("引用消息不存在");
    } else reply = 0;
    // 同一 nonce 重发视为幂等：直接返回原消息序号
    const done = await select(
      "mb_chat",
      `room=eq.${encodeURIComponent(room)}&nonce=eq.${nonce}&select=seq&limit=1`
    );
    if (done?.[0]) return { id: Number(done[0].seq) };
    const seat = await append(room, {
      profile: self,
      user_name: id.name,
      display_name: await nicknameOf(self, id.name),
      text,
      nonce,
      reply: reply || null,
      stored: stored || null,
      file: stored ? str(input, "file") : null,
      size: stored ? num(input, "size") : null
    });
    return { id: seat };
  }

  return failure("不支持的聊天操作");
}

export { remove };
