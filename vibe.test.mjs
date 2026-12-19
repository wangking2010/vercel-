import test from 'node:test';
import assert from 'node:assert/strict';
import {charge,meter,usagePage} from './api/_lib/usage.js';
import {readFile} from 'node:fs/promises';
import {Script, runInNewContext} from 'node:vm';
const user = {name:'reader',profile:'reader-1'};
test('计价区分缓存、未知、零价及不同渠道',()=>{
  const rate = JSON.stringify({'a:m':{input:2,output:6,cached:1},'free:m':{input:0,output:0}});
  const usage = {prompt_tokens:100,completion_tokens:20,prompt_tokens_details:{cached_tokens:40}};
  assert.equal(charge(usage,'a','m',rate).cny,0.00028);
  assert.equal(charge(usage,'free','m',rate).cny,0);
  assert.equal(charge(usage,'b','m',rate).cny,null);
  assert.equal(charge(null,'free','m',rate).total,null);
  assert.equal(charge({total_tokens:25},'a','m',rate).cny,null);
});
test('分片流不保存正文和密钥，同次只记一次',async()=>{
  const rows=[]; const m=meter({user,channel:'a',apiKey:'private'},'m',(_,row)=>rows.push(row));
  const source=Buffer.from('data: {"choices":[{"delta":{"content":"秘密"}}]}\r\n\ndata: {"usage":{"prompt_tokens":10,"completion_tokens":20}}\n\ndata: [DONE]');
  for(const byte of source) m.feed(Buffer.from([byte]));
  await m.finish('ok'); await m.finish('idle');
  assert.equal(rows.length,1); assert.equal(rows[0].v.total,30); assert.equal(rows[0].v.status,'ok');
  assert.doesNotMatch(JSON.stringify(rows),/秘密|private/);
});
test('多行 SSE、CR 分隔、超大事件隔离及用量缺失', async () => {
  const rows = [];
  const save = (_, row) => rows.push(row.v);
  const a = meter({user, channel:'a', requested:'alias'}, 'candidate', save);
  const wire = Buffer.from('data: ' + 'x'.repeat(270000) + '\r\ndata: {"usage":{"total_tokens":999}}\r\n\r\n' +
    'data: {"model":"模型-v2",\r\ndata: "usage":{"input_tokens":10,"output_tokens":9,"output_tokens_details":{"reasoning_tokens":4}}}\r\n\r\ndata: [DONE]\r\n\r\n');
  for (let i = 0; i < wire.length; i += 17) a.feed(wire.subarray(i, i + 17));
  await Promise.all([a.finish('ok'), a.finish('network')]);
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'ok');
  assert.equal(rows[0].actual_model, '模型-v2'); assert.equal(rows[0].reasoning_tokens, 4);
  assert.equal(rows[0].total_tokens, 19);
  for (const [payload, expected] of [[': ping\r\r', 'incomplete'], ['event: error\rdata: {}\r\r', 'error'], ['data: [DONE]\r\r', 'ok']]) {
    const m = meter({user, channel:'a'}, 'm', save);
    m.feed(Buffer.from(payload)); await m.finish('ok');
    assert.equal(rows.at(-1).status, expected); assert.equal(rows.at(-1).total_tokens, null);
  }
});

test('审计按登录账户隔离，拒绝普通用户全站查询',async()=>{
  const res={setHeader(){},status(n){this.code=n;return this},json(v){return v}};
  let query; const call=(scope,who)=>usagePage({method:'GET'},res,new URLSearchParams({scope}),async()=>who,(_,q)=>{query=q;return []});
  await call('mine',null); assert.equal(res.code,401);
  await call('all',user); assert.equal(res.code,403); assert.equal(query,undefined);
  await call('mine',user); assert.ok(query.includes(':'+Buffer.from(user.profile).toString('hex')+'&'));
  await call('all',{...user,name:'qwwq',admin:true}); assert.equal(res.code,200); assert.match(query,/v1:\*&/);
});
test('主站脚本可解析，预览仅开脚本权限',async()=>{
  const html=await readFile(new URL('ai.html',import.meta.url),'utf8');
  for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(m[1]);
  const js=await readFile(new URL('assets/vibe.js',import.meta.url),'utf8');new Script(js);
  assert.match(js,/setAttribute\('sandbox','allow-scripts'\)/);assert.doesNotMatch(js,/allow-same-origin/);
});

test('画布：提取版本、编辑、隔离预览、保护草稿并忽略迟到导入', async () => {
  const nodes = new Map();
  const node = () => ({hidden:true, value:'', classList:{toggle(){}}, attrs:{},
    setAttribute(k,v){ this.attrs[k] = v; }, replaceChildren(...children){ this.children = children; }});
  const el = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const js = await readFile(new URL('assets/vibe.js', import.meta.url), 'utf8');
  let choice = false;
  const factory = runInNewContext(js + '\ncreateVibe', {document:{getElementById:el, createElement:node}, Option:function(){}, confirm:()=>choice});
  const t = {messages:[{role:'assistant',content:'```html\n<h1>版本</h1>\n```'}, {role:'assistant',content:'```html\n未完成\n```',aborted:true}]};
  const studio = factory({ensure:()=>t, ready:()=>true, toast:()=>{}});
  el('vibe-toggle').onclick();
  assert.equal(el('v-code').value, '<h1>版本</h1>');
  el('v-run').onclick();
  const [frame] = el('v-frame').children;
  assert.equal(frame.attrs.sandbox, 'allow-scripts');
  assert.match(frame.srcdoc, /connect-src 'none'/);
  assert.equal(el('v-code').hidden, true);
  el('v-edit').onclick(); el('v-code').value = '<p>草稿</p>'; el('v-code').oninput();
  el('v-rev').selectedIndex = 0; el('v-rev').onchange();
  assert.equal(studio.allow(), false); assert.equal(el('v-code').value, '<p>草稿</p>');
  assert.match(studio.messages([{role:'user',content:'修改'}])[1].content, /草稿/);
  choice = true;
  let finishImport;
  const waiting = el('v-file').onchange({target:{files:[{name:'ok.html',size:1,text:()=>new Promise(resolve=>{finishImport=resolve;})}]}});
  el('vibe-toggle').onclick(); el('vibe-toggle').onclick();
  finishImport('迟到的文件'); await waiting;
  assert.equal(el('v-code').value, '<p>草稿</p>');
  await el('v-file').onchange({target:{files:[{name:'ok.html',size:1,text:async()=>'<b>导入</b>'}]}});
  assert.equal(el('v-code').value, '<b>导入</b>');
});
