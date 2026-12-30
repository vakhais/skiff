// Skiff's bridge to the official Claude Agent SDK, run with Node from the
// Skiff tools folder. It drives the user's own installed, signed-in Claude
// Code (never a bundled one) and handles no credentials. One JSON object per
// line each way; Skiff's native side keeps every decision.
//   in:  {start:{...}} | {models:{claude}} | {usage:{claude}} | {answer:{id,result}} | {steer:{id,text}} | {stop:true}
//   out: {msg} | {ask:{id,...}} | {steer:{id,status}} | {context:{used,limit}} | {models} | {usage} | {done} | {error}
import {query} from '@anthropic-ai/claude-agent-sdk';
import {createInterface} from 'node:readline';

const out=o=>process.stdout.write(JSON.stringify(o)+'\n');
const waiting=new Map();
let current=null,stopped=false,nextId=0;
// Instructions added to the running turn that Claude Code has not read yet.
const steering=new Set(),pickedUp=new Set();
let addSteer=null;

// The prompt stays open until the turn's result so permission requests work
// and more instructions can be added. 'next' is read at the next tool call.
function promptStream(text,done){
 const more=[];let wake;
 addSteer=({id,text})=>{steering.add(id);more.push({...user(text),uuid:id,priority:'next'});wake?.()};
 return (async function*(){
  yield user(text);
  for(let open=true;open;){
   while(more.length)yield more.shift();
   open=await Promise.race([done.then(()=>false),new Promise(r=>wake=()=>r(true))]);
  }
 })();
}
const user=text=>({type:'user',message:{role:'user',content:text},parent_tool_use_id:null,session_id:''});
const settle=(id,status)=>{if(steering.delete(id))out({steer:{id,status}})};
// What the turn did not read is taken back out of Claude Code's queue. One
// that cannot be taken back was already picked up and gets a turn of its own.
async function takeBack(q){
 for(const id of [...steering]){
  const cancelled=await q.cancelAsyncMessage?.(id).catch(()=>null);
  if(cancelled)settle(id,'returned');
  else if(cancelled===false)pickedUp.add(id)
 }
 return steering.size>0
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
 if(s.effort)o.effort=s.effort;
 // query() reads systemPrompt.append on the Claude Code preset. The separate
 // appendSystemPrompt option belongs to attaching a prewarmed process.
 if(s.rules)o.systemPrompt={type:'preset',preset:'claude_code',append:s.rules};
 return o;
}
async function start(s){
 let finish;const done=new Promise(r=>finish=r);
 const extra=s.mode==='agent'?{
  // A project may replace only MCP discovery. Keep CLI hooks, rules and permissions.
  settingSources:s.isolated?[]:['user','project','local'],permissionMode:s.permissionMode,canUseTool,includePartialMessages:true,
  ...(s.isolated||s.projectMcp?{strictMcpConfig:true}:{}),
  // Claude Code repeats a user message when it reads it.
  extraArgs:{'replay-user-messages':null},
  ...(s.mcpServers||s.projectMcp?{mcpServers:s.mcpServers||{}}:s.skiffTools?{mcpServers:{skiff_connections:s.skiffTools}}:{}),
  ...(s.permissionMode==='bypassPermissions'?{allowDangerouslySkipPermissions:true}:{}),
  }:{
  // No checkout: no local built-ins, project/user settings or third-party MCP.
  settingSources:[],mcpServers:s.mode==='connections'?s.mcpServers:{},strictMcpConfig:true,includePartialMessages:true,
  tools:s.questions?['AskUserQuestion']:[],
  ...(s.questions||s.mode==='connections'?{permissionMode:'default',canUseTool}:{permissionMode:'dontAsk'}),
  ...(s.schema?{outputFormat:{type:'json_schema',schema:s.schema}}:{}),
  };
 if(s.resume)extra.resume=s.resume;
 const q=query({prompt:promptStream(s.prompt,done),options:options(s,extra)});
 current=q;
 // Claude can finish a turn while its background agents still have reports
 // to deliver. Keep the input open for those reports and the next result.
 // Never wait for a dev server, monitor, or background shell.
 const agents=new Map();
 let last,deadline,provisional=false;
 const unfinished='Claude 하위 작업의 최종 답변을 받지 못했어요. 이 대화에서 이어서 확인해 주세요.';
 try{
  for await(const m of q){
   clearTimeout(last);
   if(m.type==='system'){
    if(m.subtype==='background_tasks_changed'&&Array.isArray(m.tasks)){
     agents.clear();
     for(const t of m.tasks)if(t.task_type==='local_agent'&&!t.ambient)agents.set(t.task_id,t.run_id)
    }
    if(m.subtype==='task_started'&&m.task_type==='local_agent'&&m.is_backgrounded===true)
     agents.set(m.task_id,m.run_id);
    if(m.subtype==='task_notification'&&(!m.run_id||!agents.get(m.task_id)||agents.get(m.task_id)===m.run_id))
     agents.delete(m.task_id)
   }
   if(m.type==='user'&&m.isReplay){settle(m.uuid,'delivered');continue}
   if(m.type==='result'){
    if(!m.is_error&&m.subtype==='success'&&agents.size){
     if(!provisional){
      provisional=true;
      out({msg:{type:'agent_wait',active:true}});
      deadline=setTimeout(()=>{out({error:unfinished});finish();q.close?.()},10*60*1000)
     }
     continue
    }
    if(provisional){
     clearTimeout(deadline);provisional=false;
     out({msg:{type:'agent_wait',active:false}})
    }
    if(steering.size&&await takeBack(q)){
     out({msg:m});last=setTimeout(finish,8000);continue
    }
    addSteer=null;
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
  if(provisional&&!stopped)throw new Error(unfinished);
  // Sending these again would repeat them.
  for(const id of [...steering])if(pickedUp.has(id))settle(id,'delivered');
  out({done:true});
 }catch(e){out(stopped?{done:true}:{error:String(e?.message||e).slice(0,2000)})}
 finally{clearTimeout(deadline);clearTimeout(last);finish();process.exit(0)}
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
 else if(m.steer){if(addSteer)addSteer(m.steer);else out({steer:{id:m.steer.id,status:'returned'}})}
 else if(m.stop){stopped=true;for(const [,r] of waiting)r({behavior:'deny',message:'Stopped by the user.',interrupt:true});waiting.clear();
  Promise.resolve(current?.interrupt?.()).catch(()=>{}).finally(()=>{current?.close?.();setTimeout(()=>process.exit(0),500)})}
}).on('close',()=>{current?.close?.();process.exit(0)});
