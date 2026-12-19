import { randomUUID } from 'node:crypto';
import { json, fail, readBody } from '../../memory-box/lib/http.js';
import { select, insert, update, newStorage, storageGet, storagePut } from '../../memory-box/lib/supa.js';
import { identity } from '../../memory-box/lib/auth.js';

// Use an isolated key range, never return arbitrary metadata or account data.
const prefix = 'sealed.v1.';
const limits = {title:48, material:60, reason:600, effect:600, use:600, risk:600, seal:600, note:600};
export function cleanDossier(d) {
  if (!d || !Array.isArray(d.ids) || !d.ids.length || d.ids.length > 12 ||
      d.ids.some(i => !Number.isInteger(i) || i < 0 || i >= 338) || new Set(d.ids).size !== d.ids.length ||
      ![0,1,2,3].includes(d.level) || typeof d.art !== 'boolean') return null;
  const out = {ids:d.ids,level:d.level,art:d.art};
  for (const [key,max] of Object.entries(limits)) {
    if (typeof d[key] !== 'string' || !d[key].trim() || d[key].length > max) return null;
    out[key] = d[key].trim();
  }
  return out;
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
async function findRecord(id) {
  if (typeof id !== 'string' || !uuid.test(id)) return null;
  const [row] = await select('mb_meta',`k=like.${prefix}*.${id}&select=k,v&limit=1`);
  return row?.v?.id === id && cleanDossier(row.v.dossier) ? row : null;
}

export async function artworkWriter(id,user) {
  const row = await findRecord(id);
  if (!row || !user?.name || user.disabled || (!user.admin && row.v.owner !== user.name)) return null;
  return async (bytes,mime) => {
    const version = randomUUID();
    const location = newStorage(id,'sealed:'+id);
    await storagePut(id,bytes,mime,location);
    const artwork = {version,location,mime};
    const previous = row.v.artwork?.version;
    const condition = previous ? `eq.${previous}` : 'is.null';
    const saved = await update('mb_meta',`k=eq.${encodeURIComponent(row.k)}&v->artwork->>version=${condition}`,
      {v:{...row.v,artwork}});
    if (saved?.[0]?.v?.artwork?.version !== version) throw Error('Archive write not confirmed');
    return version;
  };
}

async function serveArt(res,params) {
  const id = params.get('art');
  const art = (await findRecord(id))?.v.artwork;
  if (!art?.location || art.version !== params.get('version') || !['image/png','image/jpeg','image/webp'].includes(art.mime))
    return fail(res,404,'未找到该图版');
  const file = await storageGet(id,undefined,art.location);
  if (!file.ok) return fail(res,503,'图版暂不可用');
  const bytes = Buffer.from(await file.arrayBuffer());
  res.statusCode = 200;
  res.setHeader('Content-Type',art.mime);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','public, max-age=86400, immutable');
  return res.end(bytes);
}

export default async function relics(req,res) {
  try {
    if (req.method === 'GET') {
      const params = new URL(req.url,'http://local').searchParams;
      if (params.has('art')) return await serveArt(res,params);
      const offset = Number(params.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return fail(res,400,'分页不正确');
      const rows = await select('mb_meta',`k=like.${prefix}*&select=v&order=k.desc&limit=24&offset=${offset}`);
      const items = [];
      for (const {v} of rows) {
        const dossier = cleanDossier(v?.dossier);
        if (dossier && typeof v.id === 'string' && typeof v.created_at === 'string') {
          if (uuid.test(v.artwork?.version)) {
            dossier.art = true;
            dossier.version = v.artwork.version;
          }
          items.push({id:v.id,created_at:v.created_at,dossier});
        }
      }
      return json(res,{items,next:rows.length === 24 ? offset+24 : null});
    }
    if (req.method !== 'POST') return fail(res,405,'不支持此操作');
    const user = await identity(req);
    if (!user || user.disabled) return fail(res,401,'请先登录小站');
    let dossier;
    try {
      const buf = await readBody(req,16384);
      if (buf.length > 16384) return fail(res,413,'档案过长');
      dossier = cleanDossier(JSON.parse(buf.toString('utf8'))?.dossier);
    } catch { return fail(res,400,'无法读取档案'); }
    if (!dossier) return fail(res,400,'档案字段不完整或格式不正确');
    const id = randomUUID(), created_at = new Date().toISOString();
    const item = {id,created_at,dossier};
    await insert('mb_meta',{k:prefix+created_at+'.'+id,v:{...item,owner:user.name}});
    return json(res,item,201);
  } catch { return fail(res,503,'小站档案暂时不可用'); }
}
