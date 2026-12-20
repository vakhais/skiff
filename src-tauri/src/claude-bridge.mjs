// Skiff's bridge to the official Claude Agent SDK, run with Node from the
// Skiff tools folder. It drives the user's own installed, signed-in Claude
// Code (never a bundled one) and handles no credentials. One JSON object per
// line each way; Skiff's native side keeps every decision.
//   in:  {start:{...}} | {models:{claude}} | {usage:{claude}} | {answer:{id,result}} | {stop:true}
//   out: {msg} | {ask:{id,...}} | {context:{used,limit}} | {models} | {usage} | {done} | {error}
import {query} from '@anthropic-ai/claude-agent-sdk';
import {createInterface} from 'node:readline';

const out=o=>process.stdout.write(JSON.stringify(o)+'\n');
const waiting=new Map();
let current=null,stopped=false,nextId=0;

// The prompt stays open until the turn's result so permission requests work.
function promptOnce(text,done){
 return (async function*(){
  yield {type:'user',message:{role:'user',content:text},parent_tool_use_id:null,session_id:''};
  await done;
 })();
}
function canUseTool(toolName,input,o){
 const id='a'+(++nextId);
 out({ask:{id,tool:toolName,input,reason:o.decisionReason??null,blockedPath:o.blockedPath??null,
  title:o.title??null,description:o.description??null,mcp:o.mcpServer??null,toolUseId:o.toolUseID??null}});
 return new Promise(resolve=>{
  waiting.set(id,resolve);
  o.signal?.addEventListener('abort',()=>{if(waiting.delete(id))resolve({behavior:'deny',message:'Stopped.'})});
 });
}
function options(s,extra={}){
 const o={cwd:s.cwd,pathToClaudeCodeExecutable:s.claude,persistSession:true,
  stderr:()=>{},...extra};
 if(s.model&&s.model!=='default')o.model=s.model;
 return o;
}
async function start(s){
 let finish;const done=new Promise(r=>finish=r);
 const extra=s.mode==='agent'?{
  // The user's own Claude Code settings, hooks and MCP servers apply, as in other ADEs.
  settingSources:['user','project','local'],permissionMode:s.permissionMode,canUseTool,includePartialMessages:true,
  ...(s.skiffTools?{mcpServers:{skiff_connections:s.skiffTools}}:{}),
  ...(s.permissionMode==='bypassPermissions'?{allowDangerouslySkipPermissions:true}:{}),
  ...(s.rules?{appendSystemPrompt:s.rules}:{})}:{
  // Text only: no tools, no settings, no MCP servers.
  settingSources:[],tools:[],mcpServers:{},strictMcpConfig:true,permissionMode:'dontAsk',includePartialMessages:true,
  ...(s.schema?{outputFormat:{type:'json_schema',schema:s.schema}}:{}),
  ...(s.rules?{appendSystemPrompt:s.rules}:{})};
 if(s.resume)extra.resume=s.resume;
 const q=query({prompt:promptOnce(s.prompt,done),options:options(s,extra)});
 current=q;
 try{
  for await(const m of q){
   if(m.type==='result'){
    try{const c=await q.getContextUsage({detail:'summary'});out({context:{used:c.totalTokens,limit:c.maxTokens}})}catch{}
    out({msg:m});finish();break;
   }
   if(m.type==='stream_event'){
    const e=m.event;
    if(e?.type==='content_block_delta'&&e.delta?.type==='text_delta'&&!m.parent_tool_use_id)out({msg:{type:'delta',text:e.delta.text}});
    continue;
   }
   if(m.type==='system'&&m.subtype!=='init')continue;
   out({msg:m});
  }
  out({done:true});
 }catch(e){out(stopped?{done:true}:{error:String(e?.message||e).slice(0,2000)})}
 finally{finish();process.exit(0)}
}
// Asks the CLI without a model turn: its model list, or its plan usage
// (the SDK marks the usage call experimental, so a missing method is an error).
async function inspect(s,ask){
 let finish;const done=new Promise(r=>finish=r);
 const q=query({prompt:(async function*(){await done})(),options:options({cwd:s.cwd,claude:s.claude},{settingSources:['user'],tools:[],mcpServers:{},strictMcpConfig:true})});
 try{out(await ask(q))}catch(e){out({error:String(e?.message||e).slice(0,2000)})}
 finally{finish();q.close?.();process.exit(0)}
}
const usageCall='usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';
createInterface({input:process.stdin}).on('line',line=>{
 let m;try{m=JSON.parse(line)}catch{return}
 if(m.start)start(m.start);
 else if(m.models)inspect(m.models,async q=>({models:await q.supportedModels()}));
 else if(m.usage)inspect(m.usage,async q=>{if(typeof q[usageCall]!=='function')throw new Error('usage unsupported');const u=await q[usageCall]({skipBehaviors:true});return {usage:{plan:u.subscription_type,available:u.rate_limits_available,limits:u.rate_limits}}});
 else if(m.answer){const r=waiting.get(m.answer.id);if(r){waiting.delete(m.answer.id);r(m.answer.result)}}
 else if(m.stop){stopped=true;for(const [,r] of waiting)r({behavior:'deny',message:'Stopped by the user.',interrupt:true});waiting.clear();
  Promise.resolve(current?.interrupt?.()).catch(()=>{}).finally(()=>{current?.close?.();setTimeout(()=>process.exit(0),500)})}
}).on('close',()=>{current?.close?.();process.exit(0)});
