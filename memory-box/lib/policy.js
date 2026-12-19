/* ============================================================
   路径与权限规则 —— 逐条对照固件 firmware/main/policy.c
   前端的“能不能点”完全依赖这里的判断结果，规则必须一致。
   ============================================================ */

export const PATH_CAP = 512;

const ACTION = { READ: "read", MODIFY: "modify", CREATE: "create" };

export function userValid(s) {
  return typeof s === "string" && /^[a-z0-9_-]{3,24}$/.test(s);
}

export function pathValid(p) {
  if (typeof p !== "string" || p[0] !== "/" || p.length >= PATH_CAP) return false;
  if (p === "/") return true;
  for (const part of p.slice(1).split("/")) {
    const n = Buffer.byteLength(part, "utf8");
    if (!n || n > 255) return false;
    if (part.endsWith(".") || part.endsWith(" ")) return false;
    if (part.startsWith(" ") || part === "." || part === "..") return false;
    // 与固件同一套非法字符（FAT 保留字符 + ~）
    if (/[\\:*?"<>|~\u0000-\u001f\u007f]/.test(part)) return false;
  }
  return true;
}

export function pathWithin(p, root) {
  if (root === "/") return typeof p === "string" && p.startsWith("/");
  return p === root || p.startsWith(root + "/");
}

export const lowerPath = p => String(p).toLowerCase();

/** 固件 path_allowed：管理员写操作不能碰根/ /users / /shared 本身 */
export function pathAllowed(user, admin, p, write) {
  if (!pathValid(p)) return false;
  const lower = lowerPath(p);
  if (
    lower.includes("/.mb-") ||
    pathWithin(lower, "/.memory-system") ||
    pathWithin(lower, "/.memory-backup") ||
    pathWithin(lower, "/.memory-settings") ||
    pathWithin(lower, "/.memory-index") ||
    lower.startsWith("/.memory-restore-") ||
    lower.startsWith("/.memory-quarantine-")
  ) {
    return false;
  }
  if (admin) {
    if (!write) return true;
    return p !== "/" && lower !== "/users" && lower !== "/shared";
  }
  // 共享区对所有人可读
  if (!write && pathWithin(lower, "/shared")) return true;
  if (!user) return false;
  const root = `/users/${user}`;
  if (!pathWithin(lower, root)) return false;
  if (!write) return true;
  return lower !== root;
}

/** 固件 file_allowed：高级用户可读全站，只能新增副本 */
export function fileAllowed(user, admin, advanced, p, action) {
  if (!pathValid(p)) return false;
  const lower = lowerPath(p);
  if (lower.includes("/.mb-") || lower.includes("/.memory-")) return false;
  if (pathAllowed(user, admin, p, action !== ACTION.READ)) return true;
  if (!advanced || !user) return false;
  if (pathWithin(lower, "/users")) return false;
  return action === ACTION.READ || (action === ACTION.CREATE && lower !== "/");
}

/** 解析 Range；返回 {status, start, length} */
export function parseRange(header, size) {
  let start = 0;
  let length = size;
  if (!header) return { status: 200, start, length };
  if (!/^bytes=/i.test(header) || header.includes(",")) return { status: 416 };
  const spec = header.slice(6).trim();
  if (!size) return { status: 416 };
  const tail = /^-(\d+)$/.exec(spec);
  if (tail) {
    const want = Number(tail[1]);
    if (!want) return { status: 416 };
    length = Math.min(want, size);
    start = size - length;
    return { status: 206, start, length };
  }
  const both = /^(\d+)-(\d*)$/.exec(spec);
  if (!both) return { status: 416 };
  const a = Number(both[1]);
  if (!Number.isSafeInteger(a) || a >= size) return { status: 416 };
  let b = both[2] === "" ? size - 1 : Number(both[2]);
  if (!Number.isSafeInteger(b) || b < a) return { status: 416 };
  if (b >= size) b = size - 1;
  return { status: 206, start: a, length: b - a + 1 };
}

const MIME = {
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  wasm: "application/wasm",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain; charset=utf-8",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  avif: "image/avif",
  apng: "image/apng",
  bmp: "image/bmp",
  ico: "image/vnd.microsoft.icon",
  jfif: "image/jpeg",
  tif: "image/tiff",
  tiff: "image/tiff",
  heic: "image/heic",
  heif: "image/heif",
  jxl: "image/jxl",
  epub: "application/epub+zip",
  pdf: "application/pdf",
  html: "text/html",
  htm: "text/html"
};

export function mime(path) {
  const dot = String(path).lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return MIME[String(path).slice(dot + 1).toLowerCase()] || "application/octet-stream";
}

export const nameOf = p => String(p).slice(String(p).lastIndexOf("/") + 1);
export const parentOf = p => {
  const index = String(p).lastIndexOf("/");
  return index <= 0 ? "/" : String(p).slice(0, index);
};
export const joinPath = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

export { ACTION };
