import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read = path => readFileSync(new URL(path,import.meta.url),'utf8');
for(const page of ['home','welcome']) test(`${page}: mobile starts without overlays or model requests`,()=>{
  const flags=new Set(), entries=[], scripts=[];
  const document={currentScript:{hasAttribute:key=>read(page+'.html').includes(key)},
    documentElement:{classList:{toggle:(key,on)=>on?flags.add(key):flags.delete(key),contains:key=>flags.has(key)}},
    createElement:()=>({style:{},setAttribute(){}}),querySelector:()=>({appendChild:e=>entries.push(e)}),head:{appendChild:e=>scripts.push(e)}};
  const window={matchMedia:()=>({matches:true,addEventListener(){}})};
  vm.runInNewContext(read('assets/live2d-girl.js'),{document,window});
  assert.ok(flags.has('kg-compact')&&!flags.has('kg-open'));
  assert.equal(entries.length,page==='home'?1:0);
  assert.equal(scripts.length,0);
  if(entries.length){entries[0].onclick();assert.equal(scripts.length,1);entries[0].onclick();assert.ok(!flags.has('kg-open'));}
});
test('life restart: nested page loads login, submits result and renders leaderboard',async()=>{
  const html=read('pages/life-restart/view/index.html');
  assert.match(html,/src="\/assets\/mb-auth.js/);
  const elements={},window={},document={getElementById:id=>elements[id]??={style:{},classList:{add(){},remove(){}}}};
  const submissions=[];
  const MB={session:async()=>({user:'tester'}),api:async(path,opts)=>{
    if(opts.method==='POST'){submissions.push(opts.json);return {updated:true,rank:1};}
    return {list:submissions.map(r=>({...r,name:'tester'})),me:'tester'};
  }};
  vm.runInNewContext(html.split('<script>').at(-1).split('</script>')[0],{MB,window,document,AbortController,setTimeout:()=>1,clearTimeout});
  await elements.lrShowRank.onclick();
  assert.match(elements.lrRankBody.innerHTML,/还没有人上榜/);
  window.LR_setResult({age:88,score:123,judge:'good'});
  await elements.lrSubmitBtn.onclick();
  assert.equal(submissions[0].score,123);
  assert.match(elements.lrRankBody.innerHTML,/tester/);
});
