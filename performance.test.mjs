import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = name => readFileSync(new URL(name, import.meta.url), 'utf8');
function client(reply) {
  const values = new Map([['mb_token','demo']]);
  const window = {};
  const events = [];
  vm.runInNewContext(source('assets/mb-auth.js'), { window, navigator:{}, AbortController, setTimeout, clearTimeout,
    localStorage:{ getItem:k=>values.get(k), removeItem:k=>values.delete(k) }, fetch:reply,
    CustomEvent:class {}, location:{replace:url=>events.push(url)},
    document:{ getElementById:()=>null, createElement:()=>({style:{}}), body:{appendChild:()=>events.push('retry')},dispatchEvent:()=>events.push('ready') } });
  return { mb:window.MB, events, values };
}
test('guard and page share pending identity and publish once',async()=>{
  let calls=0;
  const {mb,events}=client(async(url,o)=>{calls++; assert.equal(url,'/api/mb/session?view=identity');assert.equal(o.cache,'no-store');return Response.json({user:'demo'});});
  await Promise.all([mb.session(true),mb.requireAuth(),mb.requireAuth()]);
  assert.equal(calls,1);assert.deepEqual(events,['ready']);
});
test('transient failure retries once and retains login',async()=>{
  let calls=0;
  const {mb,events,values}=client(async()=>{calls++;return new Response('',{status:503});});
  await mb.requireAuth();assert.equal(calls,2);assert.ok(values.has('mb_token'));assert.deepEqual(events,['retry']);
});
test('explicit guest clears stale login, old responses cannot clear a new login',async()=>{
  for (const switched of [true,false]) {
    const {mb,events,values}=client(async()=>Response.json({user:''}));
    const pending=mb.requireAuth(); if(switched)values.set('mb_token','new');await pending;
    assert.equal(values.get('mb_token'),switched?'new':undefined);assert.equal(events.length,switched?0:1);
  }
});
test('offline shell never intercepts API, private pages, query strings or credentials',async()=>{
  const handlers={};let saved;
  vm.runInNewContext(source('site-shell.js'),{URL,Response,self:{location:{origin:'https://example.org'},addEventListener:(n,cb)=>handlers[n]=cb},fetch:async()=>{throw Error('offline');},caches:{match:async()=>new Response('saved')}});
  for(const path of ['/api/mb/session','/notes.html','/memory/','/welcome.html?edit=1','/site/data','/home.html','/games.html']){
    saved=null;handlers.fetch({request:{method:'GET',mode:'navigate',headers:new Headers(path==='/games.html'?{Authorization:'test'}:{}),url:'https://example.org'+path},waitUntil:()=>{},respondWith:p=>saved=p});
    if(path==='/home.html')assert.equal(await (await saved).text(),'saved');else assert.equal(saved,null);
  }
});
