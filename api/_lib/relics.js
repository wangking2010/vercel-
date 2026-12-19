import { randomUUID } from 'node:crypto';
import { json, fail, readBody } from '../../memory-box/lib/http.js';
import { select, insert } from '../../memory-box/lib/supa.js';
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

export default async function relics(req,res) {
  try {
    if (req.method === 'GET') {
      const offset = Number(new URL(req.url,'http://local').searchParams.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return fail(res,400,'分页不正确');
      const rows = await select('mb_meta',`k=like.${prefix}*&select=v&order=k.desc&limit=24&offset=${offset}`);
      const items = [];
      for (const {v} of rows) {
        const dossier = cleanDossier(v?.dossier);
        if (dossier && typeof v.id === 'string' && typeof v.created_at === 'string') {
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
    await insert('mb_meta',{k:prefix+created_at+'.'+id,v:item});
    return json(res,item,201);
  } catch { return fail(res,503,'小站档案暂时不可用'); }
}
