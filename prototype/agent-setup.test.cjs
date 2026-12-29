'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'codex.js'),'utf8');
const next=()=>new Promise(resolve=>setImmediate(resolve));
const missing=()=>[
 {id:'codex',name:'Codex',ready:false,need:'cli',setup:'installCodex',note:'설치 안 됨'},
 {id:'claude',name:'Claude Code',ready:false,need:'sdk',setup:'installSdk',note:'Agent SDK 설치 필요'},
 {id:'antigravity',name:'Antigravity',ready:true}
];
const ready=p=>({id:p.id,name:p.name,ready:true});
function fixture(){
 const calls=[],list=missing(),jobs=[],menus=[],timers=new Set();
 const ctx={
  desktop:{enabled:true},ui:{settingsPage:true},state:{},remoteUI:{machine:()=>'Office',changed(){ctx.published++}},published:0,
  newChat:{active:()=>true,refresh(){ctx.refreshed++}},refreshed:0,
  setInterval:fn=>{timers.add(fn);return fn},clearInterval:fn=>timers.delete(fn),setTimeout:()=>1,
  settingsAt:()=>ctx.ui.settingsPage,toast(){},queueMicrotask,$:()=>null,skiffMenus:{list:(_,items)=>menus.push(items)},
  esc:s=>String(s).replaceAll('<','&lt;'),ic:()=>'',each:(xs,f)=>xs.map(f).join(''),
  settingsFolds:new Map(),hostQueue:{limits:()=>null},workerRetries:()=>3,setMore:(_id,title,body)=>title+body,
  setGroup:(name,body)=>name+body,setLine:(k,v)=>k+v,btn:(go,txt)=>'['+go+'|'+txt+']',ib:go=>'['+go+']',
  refreshSettings(){if(ctx.ui.settingsPage)ctx.html=ctx.agentSettings()},
  window:{__TAURI__:{core:{invoke:async(name,args)=>{
   calls.push([name,args?.provider,args?.action]);
   if(name==='agent_providers')return list.map(x=>({...x}));
   if(name==='agent_setup')return new Promise((resolve,reject)=>jobs.push({resolve,reject}));
   if(name==='agent_auth'&&ctx.auth)return ctx.auth(args.provider);
   if(name==='agent_auth')return {signedIn:args.provider!=='codex',method:'구독'};
   if(name!=='agent_login')throw Error('unexpected '+name)
  }}}}
 };
 vm.runInNewContext(source+'\n;globalThis.peek=id=>agentAuth[id];',ctx);
 return {ctx,calls,jobs,list,menus,timers,open:async()=>{await ctx.loadProviders('settings');await next()}}
}

test('the missing CLI and a signed-in Claude without SDK have one distinct setup action each',async()=>{
 const {ctx,calls,open,menus}=fixture();
 await open();
 assert.match(ctx.html,/Office.*CLI를 찾지 못했어요.*agentSetup:codex\|CLI 설치/);
 assert.match(ctx.html,/로그인됨 · 구독 · Agent SDK 설치 필요.*agentSetup:claude\|SDK 설치/);
 assert.doesNotMatch(ctx.html,/agentLogin:claude|agentUsage:claude/);
 assert.match(ctx.html,/agentUsage:antigravity/);
 assert.ok(!calls.some(([cmd,id])=>cmd==='agent_setup'||cmd==='agent_login'||cmd==='agent_auth'&&id==='codex'));
 await ctx.agentAuthAction('agentMore','codex');
 assert.equal(menus[0][0].label,'다시 찾기');
 assert.match(ctx.agentChoices(),/settings:4.*설정 열기/);
 await ctx.agentAuthAction('agentLogin','codex');
 await ctx.agentAuthAction('agentSetup','antigravity');
 assert.ok(!calls.some(([cmd])=>cmd==='agent_setup'||cmd==='agent_login'))
});

test('install once per provider, publish both in either completion order and reuse Claude login',async()=>{
 const {ctx,list,calls,open,jobs}=fixture();
 await open();
 const first=ctx.agentAuthAction('agentSetup','codex');
 await ctx.agentAuthAction('agentSetup','codex');
 const second=ctx.agentAuthAction('agentSetup','claude');
 assert.equal(jobs.length,2);
 assert.deepEqual(calls.filter(([cmd])=>cmd==='agent_setup'),[['agent_setup','codex','installCodex'],['agent_setup','claude','installSdk']]);
 list[1]=ready(list[1]);jobs[1].resolve();await second;await next();
 assert.match(ctx.html,/agentUsage:claude/);
 assert.doesNotMatch(ctx.html,/agentSetup:claude|agentLogin:claude/);
 assert.match(ctx.html,/설치 중/);
 list[0]=ready(list[0]);jobs[0].resolve();await first;await next();
 assert.match(ctx.html,/agentLogin:codex/);
 assert.match(ctx.agentChoices(),/agentNew:codex.*agentNew:claude/);
 assert.equal(ctx.published,3);
 assert.ok(!calls.some(([cmd])=>cmd==='agent_login'))
});

test('failure stays actionable and a manual install can be found without restarting or sending anything',async()=>{
 const {ctx,list,calls,open,jobs}=fixture();
 await open();
 const pending=ctx.agentAuthAction('agentSetup','codex');
 jobs[0].reject('설치 실패 <retry>');await pending;
 assert.match(ctx.html,/설치 실패 &lt;retry>.*agentSetup:codex/);
 list[0]=ready(list[0]);await ctx.agentAuthAction('agentAuth','codex');await next();
 assert.doesNotMatch(ctx.html,/설치 실패|agentSetup:codex/);
 assert.match(ctx.html,/agentLogin:codex/);
 assert.equal(calls.filter(([cmd])=>cmd==='agent_setup').length,1)
});

test('a stale login result cannot re-enable a missing CLI and installing in the background preserves navigation',async()=>{
 const {ctx,list,open,jobs}=fixture();
 let finish;
 ctx.auth=id=>id==='claude'?new Promise(r=>finish=r):{signedIn:true};
 await open();
 list[1]={...list[1],need:'cli',note:'설치 안 됨',setup:'getClaude'};
 await ctx.loadProviders('settings');
 finish({signedIn:true});await next();
 assert.equal(ctx.peek('claude'),undefined);
 const action=ctx.agentAuthAction('agentSetup','codex');
 ctx.ui.settingsPage=false;list[0]=ready(list[0]);jobs[0].resolve();await action;
 assert.equal(ctx.refreshed,1);
 assert.equal(ctx.ui.settingsPage,false)
});

test('a first Claude install prepares the SDK, and a failed second step can resume without installing the CLI again',async()=>{
 const {ctx,list,open,jobs,calls}=fixture();
 const cli={...list[1],need:'cli',note:'설치 안 됨',setup:'installClaude'};
 list[1]=cli;await open();
 assert.match(ctx.html,/agentSetup:claude\|CLI 설치/);
 const pending=ctx.agentAuthAction('agentSetup','claude');
 assert.match(ctx.html,/agentSetup:claude\|설치 중/);
 list[1]=missing()[1];jobs[0].reject('네트워크 확인');await pending;await next();
 assert.match(ctx.html,/네트워크 확인.*agentSetup:claude\|SDK 설치/);
 const finish=ctx.agentAuthAction('agentSetup','claude');
 list[1]=ready(list[1]);jobs[1].resolve();await finish;await next();
 assert.match(ctx.html,/agentUsage:claude/);
 assert.deepEqual(calls.filter(([name])=>name==='agent_setup').map(row=>row[2]),['installClaude','installSdk'])
});

test('a platform without a private runtime offers a guide, and a child window cannot install',async()=>{
 const {ctx,open,list,jobs}=fixture();
 list[0].setup='getCodex';list[1].setup='getNode';
 await open();
 assert.match(ctx.html,/agentSetup:codex\|설치 안내/);
 assert.match(ctx.html,/Node.js와 npm 필요.*agentSetup:claude\|Node.js 받기/);
 const pending=ctx.agentAuthAction('agentSetup','claude');jobs[0].resolve();await pending;
 assert.match(ctx.html,/설치 후 ⋯에서 다시 찾기/);
 ctx.desktop.child=true;
 await ctx.agentAuthAction('agentSetup','codex');
 assert.equal(jobs.length,1);
 assert.doesNotMatch(ctx.agentSettings(),/agentSetup/)
});

test('returning after browser sign-in refreshes the unsigned account without repeating login',async()=>{
 const {ctx,list,open,timers,calls}=fixture();
 list[0]=ready(list[0]);list[1]=ready(list[1]);
 await open();
 await ctx.agentAuthAction('agentLogin','codex');
 ctx.ui.settingsPage=false;
 for(const poll of [...timers])await poll();
 assert.equal(timers.size,0);
 ctx.auth=()=>({signedIn:true});
 ctx.ui.settingsPage=true;
 await open();
 assert.match(ctx.html,/agentUsage:codex/);
 assert.doesNotMatch(ctx.html,/agentLogin:codex/);
 assert.deepEqual(calls.filter(([cmd])=>cmd==='agent_login').map(c=>c[1]),['codex']);
 assert.deepEqual(calls.filter(([cmd,id])=>cmd==='agent_auth'&&id==='claude').length,1)
});

test('each sign-in check finishes independently when both accounts need a login',async()=>{
 const {ctx,list,open,timers,calls}=fixture();
 list[0]=ready(list[0]);list[1]=ready(list[1]);
 ctx.auth=()=>({signedIn:false});await open();
 await ctx.agentAuthAction('agentLogin','codex');
 await ctx.agentAuthAction('agentLogin','claude');
 assert.equal(timers.size,2);
 ctx.auth=id=>({signedIn:id==='codex'});
 for(const poll of [...timers])await poll();
 assert.equal(timers.size,1);
 ctx.auth=()=>({signedIn:true});
 for(const poll of [...timers])await poll();
 assert.equal(timers.size,0);
 assert.equal(calls.filter(([cmd])=>cmd==='agent_login').length,2)
});
