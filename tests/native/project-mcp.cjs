'use strict';
// Local daemon and disposable repositories. The harness never edits the
// user's CLI files. Providers can still update usage or trust metadata.
// Subscription tests require explicit provider names and opt-in.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{randomUUID}=require('node:crypto');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const assert=require('node:assert/strict');
const key=()=>randomUUID().replaceAll('-','').slice(0,12);
const models={codex:undefined,claude:'haiku',antigravity:'gemini-4-neon-high'};
const cli=process.argv.slice(2);
if(cli.length&&(!cli.every(p=>Object.hasOwn(models,p))||process.env.SKIFF_INVENTORY_LIVE!=='1'))throw Error('Use SKIFF_INVENTORY_LIVE=1 with codex, claude or antigravity');

async function endpoint(){
 const secret=key(),receipt=key(),mark=key(),counts={calls:0,start:0,wrong:0};
 const httpd=http.createServer(async(req,res)=>{
  if(req.url!=='/mcp'||req.headers.authorization!=='Bearer '+secret){counts.wrong++;return res.writeHead(401).end()}
  if(req.method!=='POST')return res.writeHead(405).end();
  let raw='';for await(const part of req){raw+=part;if(raw.length>65536)return res.writeHead(413).end()}
  let msg;try{msg=JSON.parse(raw)}catch{return res.writeHead(400).end()}
  const {id,method,params}=msg;
  if(id===undefined)return res.writeHead(202).end();
  const reply={id,jsonrpc:'2.0'};
  switch(method){
   case 'initialize':counts.start++;reply.result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'skiff-test',version:'1.0.0'}};break;
   case 'tools/list':reply.result={tools:[{name:'identify',description:'Return one new read-only test receipt. Use the given mark.',
    inputSchema:{type:'object',properties:{mark:{type:'string'}},required:['mark'],additionalProperties:false},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}]};break;
   case 'tools/call':{
    const ok=params.name==='identify'&&params.arguments?.mark===mark;
    if(ok)counts.calls++;else counts.wrong++;
    reply.result={isError:!ok,content:[{type:'text',text:ok?receipt:'wrong mark'}]};break
   }
   case 'ping':reply.result={};break;
   case 'prompts/list':reply.result={prompts:[]};break;
   case 'resources/list':reply.result={resources:[]};break;
   case 'resources/templates/list':reply.result={resourceTemplates:[]};break;
   default:reply.error={code:-32601,message:'No method'};
  }
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(reply));
 });
 httpd.listen(0,'127.0.0.1');await once(httpd,'listening');
 const serverUrl='http://127.0.0.1:'+httpd.address().port+'/mcp';
 return {counts,mark,receipt,secret,config:{serverUrl,headers:{Authorization:'Bearer '+secret}},
  async close(){const end=once(httpd,'close');httpd.close();httpd.closeAllConnections();await end}}
}

async function run(provider){
 const x=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
 const registry=path.join(x.base,'registry.json'),bin=path.join(x.base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd');
 const env={...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id,SKIFF_REAL_PROVIDERS:provider?'1':'0'};
 const repo=path.join(x.base,'project'),other=path.join(x.base,'other'),tag='sample'+key();
 const main={mark:key(),receipt:key()},file=path.join(repo,'.mcp.json'),external=path.join(repo,'.agents','mcp_config.json');
 const log=n=>path.join(x.base,n+'.log');
 const events=n=>fs.existsSync(log(n))?fs.readFileSync(log(n),'utf8').trim().split(/\r?\n/):[];
 const stdio=n=>({command:process.execPath,args:[path.resolve(__dirname,'inventory-probe.cjs'),log(n),main.mark,main.receipt],env:{SKIFFTEST_FIXTURE:'true'}});
 let daemon,channel,project,second,web,active;
 async function start(){
  daemon=spawn(bin,[registry],{cwd:x.base,env,stdio:'ignore',windowsHide:true});
  await once(daemon,'spawn');
  channel=await connect(x.base,daemon.pid,{daemon,reasons:true})
 }
 async function stop(){
  channel?.socket.close();
  if(daemon?.pid&&daemon.exitCode===null&&daemon.signalCode===null){
   const done=once(daemon,'exit');daemon.kill();await done
  }
 }
 const list=async(ids=[project])=>(await channel.cmd('projectMcp',{op:'list',projects:ids})).projects;
 const save=projects=>channel.cmd('projectMcp',{op:'save',projects});
 const pick=(row,role)=>({key:row.key,revision:row.revision,role});
 const assignment=(row,picks)=>({project:row.project,version:row.version,managed:true,shared:false,picks});
 const match=(row,source)=>row.catalog.entries.find(s=>s.source===source&&s.scope==='project'&&s.name===tag);
 function safe(value){
  const text=JSON.stringify(value);
  assert.ok(![web.secret,web.config.serverUrl,path.basename(x.base),'SKIFFTEST_FIXTURE','inventory-probe.cjs'].some(v=>text.includes(v)),'Private definition escaped')
 }
 async function turn(role,session,prompt,prior,allowed,root=project,blocked=false){
  const run=active=randomUUID(),seen=new Set(),startAt=Date.now();
  const workspace={session,project:root,agent:true,toolRole:role,tier:2,worktree:false,plan:false};
  const accepted=await channel.cmd('turn',{provider,model:models[provider],session,run,prompt,prior,workspace});
  assert.equal(accepted.accepted,true);
  let thread='',unexpected=false;
  while(Date.now()-startAt<155000){
   await sleep(80);
   for(const e of channel.events.splice(0)){
    if(e.run!==run)continue;
    const b=e.body||{},a=b.approval;
    if(typeof b.thread==='string')thread=b.thread;
    if(a&&!a.status&&!seen.has(a.id)){
     seen.add(a.id);
     const allow=!!allowed&&a.kind==='mcp'&&a.server===allowed&&a.tool==='identify'&&(allowed===tag||a.serverLabel===tag);
     if(!allow&&a.kind==='mcp')console.log('approval match',{alias:a.server===allowed,original:a.server===tag,fixture:String(a.server).includes(tag),tool:a.tool==='identify',suffix:String(a.tool).endsWith('identify')});
     if(!allow)unexpected=true;
     console.log(provider,role,'approval',a.kind,allow?'fixture':'declined');
     await channel.cmd('answer',{run,id:a.id,decision:allow?'accept':'decline'})
    }
    if(b.done){
     active=null;
     const error=b.done.error;
     if(blocked){
      assert.ok(!thread&&!unexpected&&/AGY.*MCP/.test(error),'Expected to stop before launching the CLI');
      console.log(provider,'native conflict stopped before launch');
      return
     }
     const hint=error&&(/로그인/.test(error)?'login':/MCP/.test(error)?'mcp':/한도/.test(error)?'quota':/세션|대화/.test(error)?'session':'execution');
     console.log(provider,role,prior?'resume':'start',{ok:!error,thread:!!thread,same:!prior||thread===prior,ms:Date.now()-startAt,hint,unexpected});
     assert.ok(!error&&!unexpected&&thread&&(!prior||thread===prior),'Turn did not meet the session or approval contract');
     return {thread,text:b.done.result?.text||''}
    }
   }
  }
  throw Error('Timed out')
 }
 try{
  web=await endpoint();
  for(const dir of [repo,other,path.dirname(external),path.join(repo,'.codex')])fs.mkdirSync(dir);
  x.register([repo,other]);
  [project,second]=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  const cfg=JSON.stringify({mcpServers:{[tag]:stdio('main'),ignored:stdio('ignored')}});
  fs.writeFileSync(file,cfg);
  const agy=provider==='antigravity';
  fs.writeFileSync(external,JSON.stringify({mcpServers:agy?{}:{[tag]:web.config,unused:stdio('unused')}}));
  const decoy=stdio('standby');
  const toml='[mcp_servers.standby]\ncommand='+JSON.stringify(decoy.command)+'\nargs='+JSON.stringify(decoy.args)+'\n'+
    (agy?'[mcp_servers.'+tag+']\nurl='+JSON.stringify(web.config.serverUrl)+'\nhttp_headers={Authorization='+JSON.stringify(web.config.headers.Authorization)+'}\n':'');
  fs.writeFileSync(path.join(repo,'.codex/config.toml'),toml);
  const copies=[file,external,path.join(repo,'.codex/config.toml')].map(f=>[f,fs.readFileSync(f,'utf8')]);
  await start();
  const [row,empty]=await list([project,second]);
  safe(row);assert.equal(row.managed,false);
  assert.ok(!match(empty,'claude'));
  const a=match(row,'claude'),b=match(row,agy?'codex':'antigravity');
  assert.ok(a&&b&&!a.unavailable&&!b.unavailable,'Fixture servers missing');
  assert.notEqual(a.key,b.key);
  await assert.rejects(save([assignment(row,[pick(a,'main'),pick(b,'both')])]));
  await assert.rejects(save([assignment(row,[{...pick(a,'main'),command:'bad'}])]));
  await assert.rejects(save([assignment(empty,[pick(a,'main')])]));
  await assert.rejects(save([assignment(row,[pick(a,'main')]),{...assignment(empty,[]),version:'stale'}]));
  assert.equal((await list())[0].managed,false);
  const first=assignment(row,[pick(a,'main'),pick(b,'worker')]);
  await save([first]);await assert.rejects(save([first]));
  const [saved]=await list();
  assert.equal(saved.pins.length,2);safe(saved);
  const noStart=()=>assert.ok(!['ignored','unused','standby'].some(n=>events(n).length),'Unselected server started');
  noStart();assert.equal(events('main').length,0);assert.equal(web.counts.start,0);
  const memo=key(),wid=randomUUID();
  let worker;
  if(provider){
   const instructions='This is a read-only fixture. Use built-in tool discovery if needed. Never run commands or access files. No other tools or explanations.';
   const alias=v=>'sk_'+tag+'_'+v.key.slice(0,8);
   const request=v=>'Use the '+tag+' MCP server. Call identify exactly once with mark "'+v.mark+'". Reply only with the receipt. '+instructions;
   const leader=await turn('main',randomUUID(),request(main),null,alias(a));
   const counts=()=>({stdio:events('main').filter(l=>l.startsWith('start ')).length,stdioCalls:events('main').filter(l=>l==='ok').length,...web.counts,decoys:['ignored','unused','standby'].filter(n=>events(n).length)});
   console.log(provider,'main counts',counts());
   assert.ok(leader.text.includes(main.receipt),'Wrong main receipt');
   assert.deepEqual(counts(),{stdio:1,stdioCalls:1,start:0,calls:0,wrong:0,decoys:[]});
   worker=await turn('worker',wid,'Remember the word '+memo+' only for later. '+request(web),null,alias(b));
   console.log(provider,'worker counts',counts());
   assert.ok(worker.text.includes(web.receipt)&&leader.thread!==worker.thread,'Wrong worker receipt or thread');
   assert.deepEqual(counts(),{stdio:1,stdioCalls:1,start:1,calls:1,wrong:0,decoys:[]});
  }
  await save([assignment(saved,[pick(a,'main')])]);
  await stop();await start();
  const [again,untouched]=await list([project,second]);
  assert.equal(again.pins.length,1);assert.equal(again.pins[0].role,'main');assert.equal(untouched.managed,false);
  if(provider){
   const after=await turn('worker',wid,'Repeat the word from my first message. If the '+tag+' MCP identify tool is present, use it with the earlier mark. Otherwise add ABSENT. No shell, files or other tools. No explanation.',worker.thread,null);
   assert.ok(after.text.includes(memo)&&after.text.includes('ABSENT'),'Resume did not preserve memory or withdrawal');
   assert.equal(web.counts.start,1);assert.equal(web.counts.calls,1);assert.equal(web.counts.wrong,0);
   assert.equal(events('main').length,2);noStart()
  }
  for(const [f,raw] of copies)assert.ok(fs.readFileSync(f,'utf8')===raw,'Source config modified');
  if(agy){
   // AGY adds the working folder's own sources independently of ACP.
   // Neither launching an excluded entry nor starting two copies is OK.
   const folder=path.join(other,'.agents'),config=path.join(folder,'mcp_config.json');
   fs.mkdirSync(folder);
   const raw=JSON.stringify({mcpServers:{[tag]:stdio('native')}});
   fs.writeFileSync(config,raw);
   await save([assignment(untouched,[])]);
   await turn('worker',randomUUID(),'Answer only OK.',null,null,second,true);
   assert.equal(events('native').length,0);
   const [local]=await list([second]);
   await save([assignment(local,[pick(match(local,'antigravity'),'main')])]);
   const native=await turn('main',randomUUID(),'Call identify on the '+tag+' MCP server once with mark "'+main.mark+'". Reply only with its receipt. Never use files or shell.',null,tag,second);
   assert.ok(native.text.includes(main.receipt));
   assert.equal(events('native').length,2);
   assert.equal(fs.readFileSync(config,'utf8'),raw);
  }
  fs.writeFileSync(file,JSON.stringify({mcpServers:{[tag]:stdio('changed')}}));
  await assert.rejects(save([assignment(again,[pick(a,'main')])]));
  const [changed]=await list();
  assert.notEqual(match(changed,'claude').revision,a.revision);
  await save([{...assignment(changed,[]),managed:false}]);
  assert.equal((await list())[0].managed,false);
  assert.equal(events('changed').length,0);
  console.log(provider||'offline','project MCP checks passed')
 }finally{
  if(active)await channel?.cmd('cancel',{run:active}).catch(()=>{});
  try{await stop()}finally{try{await web?.close()}finally{await x.cleanup()}}
 }
}
(async()=>{for(const p of cli.length?cli:[null])await run(p)})().catch(e=>{
 const line=e.stack?.split('\n').find(s=>s.includes('project-mcp.cjs'))?.match(/\.cjs:(\d+)/)?.[1];
 console.error('Project MCP check failed',e.code||e.name,'line',line);process.exitCode=1
});
