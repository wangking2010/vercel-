/* ============================================================
   图片工作室接口

   设计要点：
   1. 不再依赖 site_image_works 表 —— 不建表也能用。生成的图直接以
      二进制返回给浏览器，前端只在本次会话里展示，不写库。
   2. 密钥由管理员（或首次配置的人）在页面上填写，加密存进 mb_secrets，
      全站登录用户共用；接口永远不把密钥回传给前端。
   3. 模型列表实时向上游 /models 拉取，拉不到就给内置候选。
   4. 每日次数记在 mb_prefs（已有表），不需要新表。
   ============================================================ */

import { identity } from '../memory-box/lib/auth.js';
import { fail, json, readJSON } from '../memory-box/lib/http.js';
import { select, insert } from '../memory-box/lib/supa.js';
import { setSecret, getSecret, secretStatus, deleteSecret, canStoreSecrets, usingBuiltinMaterial } from '../memory-box/lib/secrets.js';

const SIZES = new Set(['auto', '1024x1024', '1536x1024', '1024x1536']);
const IN_MAX = 2 * 1024 * 1024;
const OUT_MAX = 4 * 1024 * 1024;
const MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const SECRET_NAME = 'image';
import {take, limits, defaults} from '../memory-box/lib/member.js';
const DEFAULT_BASE = 'https://api-slb.micuapi.ai';
const FREE_BASE = 'https://image.pollinations.ai';
const FALLBACK_MODELS = {
  free: ['flux', 'turbo'],
  paid: ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'dall-e-3']
};
const problem = (status, message) => Object.assign(new Error(message), { status, display: true });

/* 管理员判定：mb_users.admin，或环境变量 ADMIN_USERS 里列出的账号。
   后者是为了在数据库里懒得改、或不知道谁是 admin 时也能管密钥。 */
function isAdmin(user) {
  if (user && user.admin) return true;
  if (user?.name === 'admin') return false;
  const list = (process.env.ADMIN_USERS || '').split(',').map(x => x.trim()).filter(Boolean);
  return !!user && list.includes(user.name);
}

function imageType(buf) {
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buf.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

function fromBase64(text, limit, status) {
  if (typeof text !== 'string' || text.length > Math.ceil(limit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw problem(status, '图片格式无效或超过大小上限');
  }
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length > limit || !imageType(bytes)) throw problem(status, '仅支持大小合规的 PNG、JPEG 或 WebP 图片');
  return bytes;
}

async function readLimited(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw problem(502, '没有收到图片数据');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw problem(502, '生成的图片超过站点 4 MiB 上限，请换一个尺寸或模型');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function safeModel(name) {
  const value = String(name || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,119}$/.test(value) ? value : '';
}

/* 主域名：api-slb.micuapi.ai -> micuapi.ai；image.test -> image.test。
   常见二级后缀（co.uk / com.cn 等）多取一段，避免把 co.uk 当成站点。 */
const MULTI_SUFFIX = /^(co|com|net|org|gov|edu|ac)\.[a-z]{2}$/;
function siteOf(host) {
  const parts = String(host || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const tail = parts.slice(-2).join('.');
  return MULTI_SUFFIX.test(tail) ? parts.slice(-3).join('.') : tail;
}

/* 明确不许访问的目标：内网、回环、单标签主机、字面 IP。 */
const BLOCKED_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home|.*\.arpa|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]|[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,})$/i;

/* ---------- 出图地址校验 ----------
   OpenAI 兼容中转常把成品图放在自己的 CDN，域名和接口域名并不相同；
   老版本只放行「接口域名 + AI_IMAGE_DOWNLOAD_HOSTS」，于是好端端出图却报
   「出图地址不在站点允许的下载域名内」。现在按三层判定：
   1) 接口域名本身、它的子域、同主域名，直接放行；
   2) AI_IMAGE_DOWNLOAD_HOSTS 里列出的域名，直接放行；
   3) 其余 https 公网地址也放行 —— 这段 URL 来自受信任的上游响应而非用户输入，
      再拦一道内网/IP 就足够防打穿。真被拦时会带上真实域名，方便管理员判断。 */
function checkDownloadUrl(raw, allowedHosts) {
  let url;
  try { url = new URL(String(raw)); } catch { throw problem(502, '出图服务返回的图片地址无效'); }
  if (url.username || url.password) throw problem(502, '出图地址带有账号信息，站点拒绝下载');
  if (url.protocol === 'http:') url.protocol = 'https:'; // 老 CDN 常给 http，能升就升
  if (url.protocol !== 'https:') throw problem(502, `出图地址不是 https（${url.protocol}），站点拒绝下载`);
  if (url.port && url.port !== '443') throw problem(502, `出图地址用了非标准端口 ${url.port}，站点拒绝下载`);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const hosts = allowedHosts || new Set();
  const listed = hosts.has(host) || Array.from(hosts).some(h => h && (host === h || host.endsWith('.' + h)));
  if (listed) return url.href;
  if (BLOCKED_HOST.test(host)) throw problem(502, `出图地址指向内网或 IP（${host}），站点拒绝下载`);
  return url.href;
}

function normalizeBase(raw, fallback) {
  try {
    const url = new URL(String(raw || fallback || DEFAULT_BASE));
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
  } catch { return ''; }
}

/* ---------- 偏好读写（复用 mb_prefs，不新增表） ---------- */
async function getPref(name, k) {
  try {
    const rows = await select('mb_prefs', `name=eq.${encodeURIComponent(name)}&k=eq.${encodeURIComponent(k)}&select=v`);
    return rows?.[0]?.v ?? null;
  } catch { return null; }
}

async function setPref(name, k, v) {
  try {
    await insert('mb_prefs', { name, k, v }, { prefer: 'resolution=merge-duplicates,return=minimal' });
    return true;
  } catch { return false; }
}

/* ---------- 配置：页面密钥 > 环境变量 > 免密钥通道 ---------- */
async function imageConfig() {
  let saved = null;
  try { saved = await getSecret(SECRET_NAME); } catch { saved = null; }
  const savedKey = (saved?.secret || '').trim();
  const envKey = (process.env.AI_IMAGE_API_KEY || '').trim();
  const key = savedKey || envKey;
  const baseRaw = (saved?.provider || '').trim() || process.env.AI_IMAGE_BASE_URL || DEFAULT_BASE;

  if (key) {
    const base = normalizeBase(baseRaw, DEFAULT_BASE);
    if (base) {
      const baseHost = new URL(base).hostname.toLowerCase();
      const downloadHosts = new Set([baseHost, siteOf(baseHost),
        ...(process.env.AI_IMAGE_DOWNLOAD_HOSTS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)]);
      return {
        free: false, key, base,
        modelsUrl: `${base}/v1/models`,
        imagesUrl: `${base}/v1/images`,
        downloadHosts,
        source: savedKey ? 'saved' : 'env',
        generateModel: process.env.AI_IMAGE_MODEL || 'gpt-image-2.5-flare',
        editModel: process.env.AI_IMAGE_EDIT_MODEL || 'gpt-image-2.5-sunburst'
      };
    }
  }

  const freeBase = normalizeBase(process.env.AI_IMAGE_FREE_BASE || FREE_BASE, FREE_BASE);
  if (!freeBase) return null;
  return { free: true, base: freeBase, modelsUrl: `${freeBase}/models`, source: 'free' };
}

/* ---------- 模型列表：实时拉取，失败回内置候选 ---------- */
const modelCache = new Map();

async function listModels(config) {
  const cacheKey = `${config.source}:${config.modelsUrl}`;
  const hit = modelCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.models;
  let models = [];
  try {
    const headers = config.free ? {} : { Authorization: `Bearer ${config.key}` };
    const response = await fetch(config.modelsUrl, { headers, signal: AbortSignal.timeout(4000), redirect: 'error' });
    if (response.ok) {
      const raw = await response.text();
      const data = JSON.parse(raw);
      const arr = Array.isArray(data) ? data : (data.data || data.models || []);
      models = arr
        .map(x => (typeof x === 'string' ? x : x?.id || x?.name || x?.model || ''))
        .map(safeModel)
        .filter(Boolean);
    }
  } catch { /* 拉不到就用候选 */ }
  models = Array.from(new Set(models)).slice(0, 60);
  if (!models.length) models = FALLBACK_MODELS[config.free ? 'free' : 'paid'].slice();
  modelCache.set(cacheKey, { at: Date.now(), models });
  return models;
}

/* ---------- 免密钥通道 ---------- */
async function generateFree(config, prompt, size, model, signal) {
  const dims = size === 'auto' ? [1024, 1024] : size.split('x').map(Number);
  const seed = Math.floor(Math.random() * 1e9);
  const query = `width=${dims[0]}&height=${dims[1]}&seed=${seed}&nologo=true&model=${encodeURIComponent(model || 'flux')}`;
  const url = `${config.base}/prompt/${encodeURIComponent(prompt)}?${query}`;
  try {
    const response = await fetch(url, { signal, redirect: 'follow' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw problem(429, '免密钥生图通道排队已满，请稍后再试');
      throw problem(502, '免密钥生图服务暂时不可用，请稍后再试');
    }
    const bytes = await readLimited(response, OUT_MAX);
    if (!imageType(bytes)) throw problem(502, '生图服务返回的不是支持的图片');
    return bytes;
  } catch (error) {
    if (error.display) throw error;
    if (signal.aborted) throw problem(504, '生成等待超时，请稍后重试');
    throw problem(502, '无法读取生图服务的返回结果');
  }
}

/* ---------- 付费通道 ---------- */
async function generate(config, prompt, size, reference, model, signal) {
  const headers = { Authorization: `Bearer ${config.key}` };
  let body;
  if (reference) {
    const type = imageType(reference);
    body = new FormData();
    body.append('image', new Blob([reference], { type }), `reference.${MIME[type]}`);
    body.append('prompt', prompt);
    body.append('model', model);
    body.append('n', '1');
    if (size !== 'auto') body.append('size', size);
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ model, prompt, size, n: 1 });
  }
  try {
    const response = await fetch(`${config.imagesUrl}/${reference ? 'edits' : 'generations'}`, { method: 'POST', headers, body, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw problem(429, '生图服务额度或频率已达上限');
      if ([401, 402, 403].includes(response.status)) throw problem(502, '生图密钥、余额或权限有问题，请联系管理员');
      if ([400, 404, 422].includes(response.status)) throw problem(422, '生图服务拒绝了本次输入，请换提示词或换一个模型');
      throw problem(502, '生图服务暂时不可用');
    }
    const raw = await readLimited(response, 6 * 1024 * 1024);
    if (imageType(raw)) {
      if (raw.length > OUT_MAX) throw problem(502,'生成图片超过 4 MiB，请选择较小尺寸');
      return raw;
    }
    let data;
    try { data = JSON.parse(raw.toString('utf8')); }
    catch { throw problem(502,'上游没有返回有效图片或 JSON，请稍后再试'); }
    const image = data?.data?.[0] ?? data?.images?.[0] ?? data;
    const encoded = typeof image === 'string' ? image : image?.b64_json ?? image?.base64 ?? (image?.url?.startsWith?.('data:image/') ? image.url : null);
    if (typeof encoded === 'string') return fromBase64(encoded.replace(/^data:image\/(?:png|jpeg|webp);base64,/i,'').replace(/\s/g,''), OUT_MAX, 502);
    if (typeof image?.url === 'string') {
      const href = checkDownloadUrl(image.url, config.downloadHosts);
      const download = await fetch(href, { signal, redirect: 'follow' });
      if (download.ok) {
        // 跳转后的最终地址也要过一遍检查，防止被 302 带去内网
        if (download.url) checkDownloadUrl(download.url, config.downloadHosts);
        const bytes = await readLimited(download, OUT_MAX);
        if (!imageType(bytes)) throw problem(502, '生图服务返回的不是支持的图片');
        return bytes;
      }
      await download.body?.cancel().catch(() => {});
      throw problem(502, `出图地址下载失败（HTTP ${download.status}，${new URL(href).hostname}），可换一个模型再试`);
    }
    throw problem(502, '生图服务没有返回可用图片');
  } catch (error) {
    if (error.display) throw error;
    if (signal.aborted) throw problem(504, '生成等待超时，站点不会自动重试');
    throw problem(502, '无法读取生图服务的返回结果');
  }
}


export default async function handler(req, res) {
  const started = Date.now(), deadline = started + 53000;
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, DELETE');
      return fail(res, 405, '不支持的请求方法');
    }
    const user = await identity(req);
    if (!user) return fail(res, 401, '请先登录小站');

    /* ===== 读状态 ===== */
    if (req.method === 'GET') {
      const config = await imageConfig();
      let hasSaved = false;
      try { hasSaved = (await secretStatus(SECRET_NAME)).has; } catch { hasSaved = false; }
      const ownerPref = await getPref(user.name, 'image_key_owner');
      const keyOwner = typeof ownerPref?.name === 'string' ? ownerPref.name : '';

      if (new URL(req.url, 'http://localhost').searchParams.get('models') === '1') {
        if (!config) return json(res, { models: [], source: 'none' });
        return json(res, { models: await listModels(config), source: config.source });
      }

      return json(res, {
        configured: !!config,
        free: !!config?.free,
        source: config?.source || 'none',
        hasSavedKey: hasSaved,
        keyOwner,
        canEditKey: isAdmin(user) || !hasSaved || keyOwner === user.name,
        isAdmin: isAdmin(user),
        // 免密钥通道对全部登录用户开放；配了密钥后同样对全部登录用户开放（这就是“所有人都用”）
        canGenerate: !!config,
        canStoreKey: canStoreSecrets(),
        builtinKeyMaterial: usingBuiltinMaterial(),
        dailyLimit: (await limits(user.name)).image ?? defaults.image
      });
    }

    /* ===== 删除密钥：只有管理员或配置者 ===== */
    if (req.method === 'DELETE') {
      const ownerPref = await getPref(user.name, 'image_key_owner');
      const keyOwner = typeof ownerPref?.name === 'string' ? ownerPref.name : '';
      if (!isAdmin(user) && keyOwner !== user.name) return fail(res, 403, '只有管理员或最初配置的人可以清除');
      try { await deleteSecret(SECRET_NAME); } catch { /* 没配置也算成功 */ }
      modelCache.clear();
      return json(res, { ok: true });
    }

    /* ===== 写操作 ===== */
    const input = await readJSON(req, 3 * 1024 * 1024);
    const action = typeof input?.action === 'string' ? input.action : '';

    if (action === 'key') {
      const ownerPref = await getPref(user.name, 'image_key_owner');
      const keyOwner = typeof ownerPref?.name === 'string' ? ownerPref.name : '';
      let hasSaved = false;
      try { hasSaved = (await secretStatus(SECRET_NAME)).has; } catch { hasSaved = false; }
      if (!isAdmin(user) && hasSaved && keyOwner !== user.name) {
        return fail(res, 403, '密钥已由管理员配置，只有管理员或最初配置的人可以修改');
      }
      const key = typeof input.key === 'string' ? input.key.trim() : '';
      if (!key || key.length > 400 || !/^[\x21-\x7e]+$/.test(key)) return fail(res, 400, '密钥格式不正确');
      const base = normalizeBase(input.base, DEFAULT_BASE);
      if (!base) return fail(res, 400, '接口地址必须是 https 开头的合法网址');
      const result = await setSecret(SECRET_NAME, key, base);
      if (result?.error) return fail(res, 503, result.error);
      if (!keyOwner) await setPref(user.name, 'image_key_owner', { name: user.name });
      modelCache.clear();
      const models = await listModels(await imageConfig());
      return json(res, { ok: true, models });
    }

    if (action === 'models') {
      const config = await imageConfig();
      if (!config) return json(res, { models: [] });
      return json(res, { models: await listModels(config) });
    }

    /* ===== 生成 ===== */
    const config = await imageConfig();
    if (!config) return fail(res, 503, '生图服务尚未配置');

    const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
    const size = input?.size || '1024x1024';
    if (!prompt || prompt.length > 2000 || !SIZES.has(size)) return fail(res, 400, '请输入 1–2000 字的提示词，并选择有效尺寸');

    let reference;
    if (input.reference !== undefined) {
      reference = fromBase64(input.reference, IN_MAX, 400);
    }
    if (config.free && reference) {
      return fail(res, 422, '当前是免密钥出图模式，暂不支持参考图；配置密钥后即可用图改图');
    }

    const requested = safeModel(input.model);
    // Automatic mode uses the configured default without waiting for model discovery.
    const available = requested ? await listModels(config) : [];
    if (requested && !available.includes(requested)) return fail(res,422,'所选模型不在当前列表，请刷新列表或选择自动模式，未扣次数');
    const model = requested && available.includes(requested)
      ? requested
      : reference
        ? (config.editModel || available[0] || 'gpt-image-2.5-sunburst')
        : (config.free ? (available[0] || 'flux') : (config.generateModel || available[0]));

    let archive;
    if (input.relicId !== undefined) {
      const { artworkWriter } = await import('./_lib/relics.js');
      archive = await artworkWriter(input.relicId,user);
      if (!archive) return fail(res,403,'仅档案作者或管理员可公开配图；旧档案请由管理员补图。');
    }
    let quota;
    try { quota = await take(user,'image'); }
    catch { return fail(res,503,'暂时无法核对生图额度，未请求上游，请稍后再试'); }
    if (!quota.ok) return fail(res, 429, `今日生图已达 ${quota.limit} 次（北京时间 08:00 重置）`);

    let bytes, mime;
    try {
      const budget = Math.min(48000, deadline - Date.now());
      if (budget < 5000) throw problem(504,'站点准备耗时过长，未请求上游');
      const signal = AbortSignal.timeout(budget);
      bytes = config.free
        ? await generateFree(config, prompt, size, model, signal)
        : await generate(config, prompt, size, reference, model, signal);
      mime = imageType(bytes);
      if (!mime) throw problem(502, '生图服务返回的不是支持的图片');
    } catch (error) {
      let note = '站内次数已退回';
      try { await quota.release(); } catch { note = '站内次数退回未确认'; }
      const status = error.display ? error.status : 502;
      console.warn('image-generation', {status, channel:config.source, edit:!!reference, elapsedMs:Date.now()-started});
      return fail(res,status,`${error.display ? error.message : '生图请求异常'}；${note}`);
    }

    // 只有明确指定公开档案才归档；写入失败时仍将原图返回给作者。
    if (archive) {
      try { res.setHeader('X-Relic-Version',await archive(bytes,mime)); }
      catch { res.setHeader('X-Relic-Status','unconfirmed'); }
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('X-Image-Model', encodeURIComponent(model));
    res.setHeader('X-Image-Source', config.free ? 'free' : 'key');
    res.setHeader('X-Quota-Left', String(quota.left));
    return res.end(bytes);
  } catch (error) {
    if (error.display) return fail(res, error.status, error.message);
    if (error.status === 413) return fail(res, 413, '参考图超过大小上限');
    return fail(res, 503, '作品服务暂不可用，请管理员检查存储配置');
  }
}
