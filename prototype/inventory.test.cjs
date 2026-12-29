'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'codex.js'),'utf8');
function setup(){
 const calls=[],drawn=[],ctx={
  desktop:{enabled:true},ui:{},projectHome:()=>false,remoteUI:{current:()=>null},
  projectFor:()=>null,cur:()=>({localId:'one'}),localRoot:()=>({id:'one',name:'repo'}),
  localHost:()=>({command:(name,args)=>new Promise((resolve,reject)=>calls.push({name,args,resolve,reject}))}),
  refreshSettings:n=>drawn.push(n)
 };
 vm.runInNewContext(source+'\n;globalThis.read=()=>agentInventory;globalThis.closePage=()=>{agentInventory=null}',ctx);
 return {calls,drawn,ctx}
}
test('local settings never send a previous project id for a paired conversation, bot or landing page',async()=>{
 const {calls,ctx}=setup();
 for(const [paired,bot,home] of [[true,false,false],[false,true,false],[false,false,true]]){
  ctx.remoteUI.current=()=>paired;
  ctx.ui.botPage=bot;
  ctx.projectHome=()=>home;
  const ready=ctx.discoverAgentInventory();
  const call=calls.at(-1);
  assert.equal(call.name,'agentInventory');
  assert.deepEqual(Object.keys(call.args),[]);
  call.resolve({mcp:[],skills:[]});await ready;
  assert.equal(ctx.read().repo,undefined)
 }
 ctx.desktop.child=true;
 await ctx.discoverAgentInventory();
 assert.equal(calls.length,3)
});
test('late discovery does not displace a new settings page or reveal error details',async()=>{
 const {calls,ctx,drawn}=setup();
 const first=ctx.discoverAgentInventory();
 assert.equal(calls[0].args.project,'one');
 ctx.localRoot=()=>({id:'two',name:'new'});
 const next=ctx.discoverAgentInventory();
 calls[1].resolve({mcp:[],skills:[]});await next;
 calls[0].resolve({mcp:[{name:'earlier'}],skills:[]});await first;
 assert.deepEqual(drawn,[4]);
 assert.equal(ctx.read().repo,'new');
 assert.equal(ctx.read().data.mcp.length,0);
 const failure=ctx.discoverAgentInventory();
 calls[2].reject(Error('private'));await failure;
 assert.equal(ctx.read().failed,true);
 assert.ok(!JSON.stringify(ctx.read()).includes('private'));
 const closed=ctx.discoverAgentInventory();
 ctx.closePage();calls[3].resolve({mcp:[],skills:[]});await closed;
 assert.equal(ctx.read(),null);
 assert.deepEqual(drawn,[4,4])
});
