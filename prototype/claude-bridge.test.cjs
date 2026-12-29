'use strict';
// The bridge as shipped, with a stand-in for the Agent SDK next to it.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const SDK=`export function query({prompt,options}){
 const how=process.env.HOW,input=prompt[Symbol.asyncIterator]();
 const q=(async function*(){
  const first=await input.next();
  yield {type:'system',subtype:'init',session_id:'x',replay:'replay-user-messages' in (options.extraArgs||{}),
   system:options.systemPrompt,model:options.model,effort:options.effort,
    sources:options.settingSources,strict:!!options.strictMcpConfig,servers:Object.keys(options.mcpServers||{}),resume:options.resume};
  const more=(await input.next()).value;
  if(how==='read')yield {...more,isReplay:true};
  yield {type:'result',result:'first'};
  if(how==='late'){yield {...more,isReplay:true};yield {type:'result',result:'second'}}
 })();
 q.cancelAsyncMessage=async()=>how==='unread';
 q.getContextUsage=async()=>({totalTokens:1,maxTokens:2});
 return q
}`;
async function drive(how,params={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skiff-bridge-')),sdk=path.join(dir,'node_modules/@anthropic-ai/claude-agent-sdk');
 try{
  fs.mkdirSync(sdk,{recursive:true});
  fs.writeFileSync(path.join(sdk,'package.json'),'{"type":"module","exports":"./sdk.mjs"}');
  fs.writeFileSync(path.join(sdk,'sdk.mjs'),SDK);
  fs.copyFileSync(path.join(__dirname,'../src-tauri/src/claude-bridge.mjs'),path.join(dir,'bridge.mjs'));
  const child=spawn(process.execPath,[path.join(dir,'bridge.mjs')],{env:{...process.env,HOW:how},windowsHide:true,stdio:['pipe','pipe','inherit']});
  const seen=[],put=o=>child.stdin.write(JSON.stringify(o)+'\n');
  const closed=new Promise(r=>child.on('close',r));
  put({start:{mode:'agent',cwd:dir,prompt:'go',permissionMode:'default',...params}});
  for await(const line of createInterface({input:child.stdout})){
   const o=JSON.parse(line);seen.push(o);
   if(o.msg?.subtype==='init')put({steer:{id:'s',text:'also'}})
  }
  await closed;
  return {steer:seen.filter(o=>o.steer).map(o=>o.steer.status),results:seen.filter(o=>o.msg?.type==='result').map(o=>o.msg.result),init:seen[0].msg,last:seen.at(-1)}
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
test('query receives the per-turn effort and appends the app rules to the Claude Code preset',async()=>{
 for(const mode of ['agent','chat']){
  const {init}=await drive('read',{mode,model:'opus',effort:'high',rules:'Test instruction'});
  assert.deepEqual(init.system,{type:'preset',preset:'claude_code',append:'Test instruction'});
  assert.deepEqual([init.model,init.effort],['opus','high'])
 }
});
test('worker MCP settings are per turn and do not displace Claude settings',async()=>{
 const servers={skiff_connections:{command:'builtin'},aux:{command:'example'}};
 const {init:normal}=await drive('read',{mcpServers:servers,resume:'prior'});
 assert.deepEqual(normal.sources,['user','project','local']);
 assert.equal(normal.strict,false);
 assert.deepEqual(normal.servers,['skiff_connections','aux']);
 assert.equal(normal.resume,'prior');
 const {init:managed}=await drive('read',{projectMcp:true,mcpServers:{aux:servers.aux}});
 assert.deepEqual([managed.sources,managed.strict,managed.servers],[normal.sources,true,['aux']]);
 const {init:none}=await drive('read',{projectMcp:true});
 assert.deepEqual([none.sources,none.strict,none.servers],[normal.sources,true,[]]);
 const {init:probe}=await drive('read',{isolated:true,mcpServers:{aux:servers.aux}});
 assert.deepEqual([probe.sources,probe.strict,probe.servers],[[],true,['aux']]);
 const {init:legacy}=await drive('read',{skiffTools:servers.skiff_connections});
 assert.deepEqual(legacy.servers,['skiff_connections']);
 const {init:chat}=await drive('read',{mode:'chat',mcpServers:servers});
 assert.deepEqual([chat.sources,chat.strict,chat.servers],[[],true,[]])
});
test('an added instruction ends as delivered or returned, never both',async()=>{
 const [read,unread,late,silent]=await Promise.all(['read','unread','late','silent'].map(how=>drive(how)));
 assert.equal(read.init.replay,true);
 assert.deepEqual([read.steer,read.results],[['delivered'],['first']]);
 assert.deepEqual([unread.steer,unread.results],[['returned'],['first']]);
 // Picked up at the very end: it gets an answer of its own.
 assert.deepEqual([late.steer,late.results],[['delivered'],['first','second']]);
 // Read without a confirmation. Returning it would send it twice.
 assert.deepEqual(silent.steer,['delivered']);
 for(const r of [read,unread,late,silent])assert.deepEqual(r.last,{done:true})
});
