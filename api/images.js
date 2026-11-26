import { randomUUID } from 'node:crypto';
import { identity } from '../memory-box/lib/auth.js';
import { fail, json, readJSON, SUPABASE_URL, SERVICE_KEY } from '../memory-box/lib/http.js';
import { select, insert, update, newStorage, storagePut, storageGet, storageDelete } from '../memory-box/lib/supa.js';

const TABLE = 'site_image_works';
const FIELDS = 'id,prompt,model,size,source_id,created_at,mime';
const SIZES = new Set(['auto', '1024x1024', '1536x1024', '1024x1536']);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const IN_MAX = 2 * 1024 * 1024;
const OUT_MAX = 4 * 1024 * 1024;
const MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const problem = (status, message) => Object.assign(new Error(message), { status, display: true });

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
      if (size > limit) throw problem(502, '生成的图片超过站点 4 MiB 上限，请尝试其他尺寸');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function providerConfig() {
  const key = (process.env.AI_IMAGE_API_KEY || '').trim();
  if (!key) {
    /* 没有配置付费密钥时，退回免密钥的公开生图服务：
       小站开箱即可出图，不需要任何环境变量；配了 key 就优先走付费通道。 */
    const base = (process.env.AI_IMAGE_FREE_BASE || 'https://image.pollinations.ai').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9.-]+(\/[\w./-]*)?$/i.test(base)) return null;
    return { free: true, base };
  }
  try {
    const base = new URL(process.env.AI_IMAGE_BASE_URL || 'https://api-slb.micuapi.ai');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null;
    const prefix = base.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
    const downloadHosts = new Set([base.hostname, ...(process.env.AI_IMAGE_DOWNLOAD_HOSTS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)]);
    return {
      key, base: `${base.origin}${prefix}/v1/images`, downloadHosts,
      generateModel: process.env.AI_IMAGE_MODEL || 'gpt-image-2.5-flare',
      editModel: process.env.AI_IMAGE_EDIT_MODEL || 'gpt-image-2.5-sunburst'
    };
  } catch { return null; }
}

/* 免密钥通道：公开文生图服务，直接把提示词放在 URL 上 */
async function generateFree(config, prompt, size) {
  const dims = size === 'auto' ? [1024, 1024] : size.split('x').map(Number);
  const seed = Math.floor(Math.random() * 1e9);
  const query = `width=${dims[0]}&height=${dims[1]}&seed=${seed}&nologo=true&model=flux`;
  const url = `${config.base}/prompt/${encodeURIComponent(prompt)}?${query}`;
  const signal = AbortSignal.timeout(48_000);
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

async function generate(config, prompt, size, reference, model) {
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
  // 不自动重试付费请求；全程共用一个生成与下载时限。
  const signal = AbortSignal.timeout(48_000);
  try {
    const response = await fetch(`${config.base}/${reference ? 'edits' : 'generations'}`, { method: 'POST', headers, body, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw problem(429, '生图服务额度或频率已达上限');
      if ([401, 402, 403].includes(response.status)) throw problem(502, '生图服务的密钥、余额或权限需要管理员检查');
      if ([400, 422].includes(response.status)) throw problem(422, '生图服务拒绝了本次输入，请调整提示词或参考图');
      throw problem(502, '生图服务暂时不可用');
    }
    const data = JSON.parse((await readLimited(response, 6 * 1024 * 1024)).toString('utf8'));
    const image = (data.data || data.images)?.[0];
    if (image?.b64_json) return fromBase64(image.b64_json, OUT_MAX, 502);
    if (typeof image?.url === 'string') {
      const url = new URL(image.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !config.downloadHosts.has(url.hostname)) {
        throw problem(502, '出图地址不在站点允许的下载域名内，请管理员检查配置');
      }
      const download = await fetch(url, { signal, redirect: 'error' });
      if (download.ok) return await readLimited(download, OUT_MAX);
      await download.body?.cancel().catch(() => {});
    }
    throw problem(502, '生图服务没有返回可用图片');
  } catch (error) {
    if (error.display) throw error;
    if (signal.aborted) throw problem(504, '生成等待超时，上游可能已受理；站点不会自动重试');
    throw problem(502, '无法读取生图服务的返回结果');
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return fail(res, 405, '不支持的请求方法');
    }
    if (!SUPABASE_URL || !SERVICE_KEY) return fail(res, 503, '小站账号或存储服务未配置');
    const user = await identity(req);
    if (!user) return fail(res, 401, '请先登录小站');
    const owner = `owner=eq.${encodeURIComponent(user.profile || user.name)}`;
    const config = providerConfig();
    // 免密钥通道对所有已登录账号开放（仍受每日 5 次上限约束）；付费通道只看白名单。
    const canGenerate = !!(config && config.free) || user.admin || (process.env.AI_IMAGE_ALLOWED_USERS || '').split(',').some(name => name.trim() === user.name);
    const lookup = async id => {
      if (typeof id !== 'string' || !UUID.test(id)) throw problem(400, '作品编号无效');
      const [row] = (await select(TABLE, `${owner}&id=eq.${id}&mime=not.is.null&select=mime,storage`)) || [];
      if (!row?.storage || !MIME[row.mime]) throw problem(404, '找不到这幅作品');
      return row;
    };
    if (req.method === 'GET') {
      const id = new URL(req.url, 'http://localhost').searchParams.get('id');
      if (id !== null) {
        const row = await lookup(id);
        const object = await storageGet(id, undefined, row.storage);
        if (!object.ok) return fail(res, 502, '云端图片读取失败');
        const bytes = await readLimited(object, OUT_MAX);
        res.statusCode = 200;
        res.setHeader('Content-Type', row.mime);
        return res.end(bytes);
      }
      const items = (await select(TABLE, `${owner}&mime=not.is.null&select=${FIELDS}&order=created_at.desc,id.desc&limit=50`)) || [];
      return json(res, { items, canGenerate, configured: !!config, free: !!(config && config.free) });
    }
    if (!canGenerate) return fail(res, 403, '此账号没有生图权限，请联系小站管理员');
    if (!config) return fail(res, 503, '生图服务尚未配置');
    const input = await readJSON(req, 3 * 1024 * 1024);
    const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
    const size = input?.size || '1024x1024';
    if (!prompt || prompt.length > 2000 || !SIZES.has(size)) return fail(res, 400, '请输入 1–2000 字的提示词，并选择有效尺寸');
    if (input.source_id !== undefined && input.reference !== undefined) return fail(res, 400, '只能选择一张参考图');
    let reference;
    if (input.source_id !== undefined) {
      const row = await lookup(input.source_id);
      const object = await storageGet(input.source_id, undefined, row.storage);
      if (!object.ok) return fail(res, 502, '参考作品读取失败');
      reference = await readLimited(object, OUT_MAX);
      if (!imageType(reference)) return fail(res, 422, '参考作品格式不受支持');
    } else if (input.reference !== undefined) {
      reference = fromBase64(input.reference, IN_MAX, 400);
    }
    if (config.free && reference) {
      return fail(res, 422, '当前是免密钥出图模式，暂不支持参考图；配好 AI_IMAGE_API_KEY 后即可用图改图');
    }
    const id = randomUUID();
    const model = reference ? config.editModel : (config.free ? 'flux' : config.generateModel);
    let reserved = false;
    for (let slot = 1; slot <= 5; slot++) {
      try {
        await insert(TABLE, { id, owner: user.profile || user.name, slot, prompt, size, model, source_id: input.source_id || null }, { prefer: 'return=minimal' });
        reserved = true;
        break;
      } catch (error) {
        // UTC 日限额由数据库唯一约束保护，并发请求也不能超额。
        if (error.status !== 409) throw error;
      }
    }
    if (!reserved) return fail(res, 429, '今日生图尝试已达 5 次（世界标准时间每日重置）');
    const bytes = config.free ? await generateFree(config, prompt, size) : await generate(config, prompt, size, reference, model);
    const mime = imageType(bytes);
    if (!mime) return fail(res, 502, '生图服务返回的不是支持的图片');
    const storage = newStorage(id, user.profile || user.name);
    await storagePut(id, bytes, mime, storage);
    let item;
    try {
      const [row] = (await update(TABLE, `${owner}&id=eq.${id}&select=${FIELDS}`, { mime, storage })) || [];
      item = row;
      if (!item) throw new Error('Missing updated row');
    } catch (error) {
      // 若写入结果不明确，先保留对象，避免数据库已保存时留下断链。
      if (error.status >= 400 && error.status < 500) await storageDelete([id], [storage]).catch(() => {});
      throw error;
    }
    return json(res, { item }, 201);
  } catch (error) {
    if (error.display) return fail(res, error.status, error.message);
    if (error.status === 413) return fail(res, 413, '参考图超过大小上限');
    return fail(res, 503, '作品服务暂不可用，请管理员检查数据库迁移与存储配置');
  }
}
