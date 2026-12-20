import {select, insert, update} from './supa.js';
const enc=encodeURIComponent;
const day=()=>new Date().toISOString().slice(0,10);
const base='member2:';
export const policyKey=name=>base+'limits:'+name;
const counter=(kind,user,date)=>`${base}${kind}:${date}:${user.profile}`;
export const defaults={space:Number(process.env.MB_USER_QUOTA_BYTES || 1073741824)/1048576,image:5,chat:null};
export function validPolicy(v){
  return ['space','image','chat'].every(k=>v[k]===null || (Number.isSafeInteger(v[k]) && v[k]>=0 && v[k]<=1000000));
}
async function read(k){return (await select('mb_meta',`k=eq.${enc(k)}&select=v`))?.[0]?.v;}
export async function limits(name){return await read(policyKey(name)) || {};}
// Optimistic compare-and-swap: two parallel requests cannot both take the last slot.
async function change(k,compute){
  for(let i=0;i<8;i++){
    const old=await read(k), next=compute(old);
    if(next===null) return null;
    if(old===undefined){
      try {await insert('mb_meta',{k,v:next},{prefer:'return=minimal'});return next;}
      catch(e){if(e.status!==409) throw e;}
    }else{
      const check=typeof old==='number'?`v=eq.${old}`:`v->>at=eq.${old.at}`;
      const rows=await update('mb_meta',`k=eq.${enc(k)}&${check}&select=k`,{v:next},{prefer:'return=representation'});
      if(rows?.length) return next;
    }
  }
  throw new Error('计数繁忙，请稍后重试');
}
async function previousImages(user,date){
  const v=(await select('mb_prefs',`name=eq.${enc(user.name)}&k=eq.imgquota&select=v`))?.[0]?.v;
  return v?.day===date && Number.isSafeInteger(v.n) && v.n>0?v.n:0;
}
export async function take(user,kind){
  const limit=(await limits(user.name))[kind]??defaults[kind];
  const date=day(), key=counter(kind,user,date);
  if(limit===0) return {ok:false,limit};
  const prior=kind==='image' && await read(key)===undefined?await previousImages(user,date):0;
  const used=await change(key,old=>{
    const n=old??prior;
    return limit!==null && n>=limit?null:n+1;
  });
  // Keep the original UTC bucket even if the request crosses reset time.
  let released=false;
  async function release(){
    if(released || used===null || kind!=='image') return;
    released=true;
    await change(key,n=>Number.isSafeInteger(n) && n>0?n-1:null);
  }
  return {ok:used!==null,limit,left:limit===null?null:limit-used,release};
}
export async function heartbeat(user){
  const at=Date.now();
  await change(base+'active:'+user.profile,old=>{
    const gap=at-(old?.at||0);
    if(gap<20000)return null;
    return {at,ms:(old?.ms||0)+(gap<=75000?gap:0)};
  });
}
export async function fileRows(){
  const rows=[];
  for(;;){
    const page=await select('mb_files',`select=path,size&is_dir=eq.false&order=path.asc&limit=500&offset=${rows.length}`);
    if(!page?.length)break;
    if(rows.length && page[0].path===rows[0].path)throw new Error('分页异常');
    rows.push(...page);if(page.length<500)break;
  }
  return rows;
}
export async function detail(user){
  const date=day();
  const [policy,active,chat,image,rows]=await Promise.all([limits(user.name),read(base+'active:'+user.profile),read(counter('chat',user,date)),read(counter('image',user,date)),fileRows()]);
  const root=`/users/${user.name}/`;
  const files=rows.filter(r=>r.path.startsWith(root)).map(r=>({path:r.path.slice(root.length),size:Number(r.size)||0}));
  return {name:user.name,realName:user.real_name||'',joined:user.created_at,policy,defaults,active,chat:chat??0,image:image??await previousImages(user,date),files,used:files.reduce((s,f)=>s+f.size,0)};
}
