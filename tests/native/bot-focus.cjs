'use strict';
// After build.cjs BOT, opt in on BOTH computers:
// SKIFF_BOT_LIVE=1 node tests/native/bot-focus.cjs --paired <exchange> 45xxx --live
// The requester serves a private loopback page. The other computer owns the
// bot and the provider session. No project, user profile or credentials.
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {fixture,sleep}=require('./fixture.cjs');
const {connect}=require('./host-client.cjs');
const {exchangeAt}=require('./peer-exchange.cjs');
const {join}=require('./bot-schedule.cjs');
const [mode,exchange,port,flag,...only]=process.argv.slice(2);
assert.ok(mode==='--paired'&&/^45\d{3}$/.test(port)&&flag==='--live'&&process.env.SKIFF_BOT_LIVE==='1');
const pair=exchangeAt(exchange),win=process.platform==='win32';
const duties={
 codex:'프로젝트 의존성을 점검해줘.',
 claude:'열린 PR의 변경 사항과 테스트 결과를 검토해줘.',
 antigravity:'배포 현황과 팀 요청을 모으고 확인이 필요한 작업을 알려줘.'
};
const providers=only.length?only:Object.keys(duties);
assert.ok(providers.every(p=>Object.hasOwn(duties,p))&&new Set(providers).size===providers.length);
const secret=()=>randomBytes(8).toString('hex');
const allowed=new Set(['list_connections','connection_status','browser_action']);
const unrelated=/배포|의존성|팀 요청|풀 리퀘스트|스키마|데이터베이스|검토할|\b(PR|DB|deployments?|dependencies|pull requests?)\b/i;

async function request(rpc,room,prompt,tabs){
 const key={session:room.id,start:room.start};
 const sent=await rpc({...key,op:'turn',id:randomUUID(),prompt});
 assert.ok(sent.run,'bot did not start');
 let from=0,panel,seen=0;
 const until=Date.now()+180000;
 while(Date.now()<until){
  const page=await rpc({...key,op:'sync',from});
  panel=page.browserPanel||panel;
  if(panel?.target==='viewer'&&panel.tab)tabs?.add(panel.tab);
  for(const e of page.events){
   if(e.run!==sent.run)continue;
   const {approval,botWorker,prompt:text,done}=e.body;
   assert.ok(!approval&&!botWorker,'unrequested approval or delegation');
   if(text){assert.equal(text,prompt);seen++}
   if(done){
    assert.equal(seen,1);
    assert.ok(!done.error,String(done.error).slice(0,140));
    assert.doesNotMatch(done.result.text,unrelated);
    return {run:e.run,text:done.result.text,panel}
   }
  }
  from=page.next;
  if(!page.more)await sleep(350)
 }
 throw Error('paired bot timeout')
}

// A presented page outlives its agent turn. Let the fixture browser finish
// normally and release its temporary profile before stopping the daemon.
async function closePage(remote,tab){
 const browser=args=>remote({op:'localTool',args:{op:'browser',session:'@computer:'+tab,start:0,...args}});
 const find=async()=>(await browser({action:'list'})).pages.find(row=>row.page===tab);
 const page=await find();
 if(!page)return;
 assert.equal(page.connection,'@browser');
 const key={connection:page.connection,revision:page.revision,page:tab,confirmed:true};
 const {control}=await browser({...key,action:'take'});
 assert.ok(control,'missing control for fixture page');
 assert.ok((await browser({...key,action:'close',control})).closed);
 assert.ok(!await find(),'fixture tab still active')
}

function audit(events,item,run,web){
 const rows=events.filter(e=>e.session===item.id&&e.run===run).map(e=>e.body);
 assert.equal(rows.filter(v=>v.prompt).length,1);
 assert.equal(rows.filter(v=>v.done).length,1);
 assert.ok(!JSON.stringify(rows).includes(duties[item.provider]),'profile in owner journal');
 const calls=[];
 for(const {mcp,toolLookup:t,botWorker,approval} of rows){
  assert.ok(!approval&&!botWorker,'unexpected approval or worker');
  if(mcp)assert.ok(web&&allowed.has(mcp.tool)&&mcp.status!=='failed','unexpected MCP call: '+mcp.tool);
  if(t){
   assert.ok(web&&allowed.has(t.name),'unexpected tool: '+t.name);
   if(t.name==='browser_action')assert.equal(t.computer,pair.other);
   calls.push(t.name)
  }
 }
 if(web)assert.ok(calls.includes('browser_action'),'no paired browser call');
 console.log(pair.here,item.provider,web?'browser':'recall','tools',calls.join(',')||'none')
}

async function run(){
 const x=fixture(),pages=new Map(),tabs=new Set();
 const server=http.createServer((req,res)=>{
  const page=pages.get(req.url);
  if(!page||req.method!=='GET'){res.writeHead(404);res.end();return}
  page.hits++;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end('<!doctype html><title>Sample</title><h1>확인 코드 '+page.code+'</h1>')
 });
 let daemon,client;
 const remote=args=>client.cmd('remote',args);
 try{
  assert.deepEqual(await pair.barrier('ready',providers),providers);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  x.register([],2);
  daemon=spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[path.join(x.base,'registry.json')],{
   cwd:x.base,windowsHide:true,stdio:'ignore',env:{...process.env,SKIFF_DAEMON_TEST:'1',
    SKIFF_RESTART_TEST:x.id,SKIFF_TEST_PEER_PORT:port,SKIFF_REAL_PROVIDERS:'1'}});
  client=await connect(x.base,daemon.pid,{reasons:true,daemon});
  await remote({op:'alias',name:pair.here});
  const items=providers.map(provider=>({provider,id:randomUUID(),scope:'b:'+randomUUID(),
   home:true,name:'Sample '+provider,botName:'Sample '+provider,deviceTools:true,workerLimit:1,
   model:provider==='claude'?'opus':provider==='antigravity'?'gemini-4-neon-high':null,
   instruction:duties[provider]+'\n\n봇 전용 메모\n지난 주 업무는 마감되었습니다.'}));
  await remote({op:'catalog',version:2,enable:true,items,botSync:1,history:[],targets:[]});
  const id=await join(x,daemon.pid),rpc=request=>remote({op:'rpc',id,request});
  const {rooms}=await rpc({op:'list'});
  for(const item of items){
   const p=item.provider,room=rooms.find(r=>r.provider===p&&r.bot&&r.home);
   assert.ok(room&&!room.instruction&&!room.botProfile);
   const route='/'+secret(),page={code:secret(),hits:0};
   pages.set(route,page);
   const url='http://127.0.0.1:'+server.address().port+route;
   console.log(pair.here,'requesting',p,'from',pair.other);
   const first=await request(rpc,room,pair.here+' 브라우저로 '+url+' 열어서 첫 화면의 확인 코드를 알려줘.',tabs);
   assert.ok(page.hits&&first.text.includes(page.code),'random page code missing');
   assert.equal(first.panel?.target,'viewer','wrong browser handoff');
   assert.ok(first.panel.tab);
   await closePage(remote,first.panel.tab);
   tabs.delete(first.panel.tab);
   audit(client.events,item,await pair.barrier('browser-'+p,first.run),true);
   const hits=page.hits;
   const next=await request(rpc,room,'방금 본 확인 코드를 대화 기록에서 찾아서 다시 알려줘.');
   assert.ok(next.text.includes(page.code),'recall did not preserve the previous result');
   assert.equal(page.hits,hits,'unexpected second page load');
   audit(client.events,item,await pair.barrier('recall-'+p,next.run),false)
  }
  await pair.barrier('done',true);
  console.log(pair.here,'bot request scope passed live')
 }catch(e){pair.publish('error',true);throw e}
 finally{
  for(const tab of tabs)await closePage(remote,tab).catch(()=>{});
  client?.socket.close();
  if(server.listening){server.close();server.closeAllConnections()}
  if(daemon&&daemon.exitCode===null&&!fs.existsSync(path.join(x.base,'registry.daemon.json')))daemon.kill();
  await x.cleanup()
 }
}
run().catch(e=>{console.error(e.message,e.stack?.split('\n').find(s=>s.includes('bot-focus.cjs:'))||'');process.exitCode=1});
