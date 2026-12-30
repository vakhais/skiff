'use strict';
// Opt-in: build.cjs ROUTE on each machine, run with the same new private
// peer-exchange directory and test port. --public visits a public login page
// without credentials. No tests use production workspaces or saved pairings.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),http=require('node:http');
const {once}=require('node:events'),assert=require('node:assert/strict'),{randomUUID:uid}=require('node:crypto');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const [exchange,port,option]=process.argv.slice(2);
const {here,other,barrier,publish}=require('./peer-exchange.cjs').exchangeAt(exchange);
const win=process.platform==='win32';
assert.match(port,/^45\d{3}$/);
assert.ok(!option||['--public','--default','--legacy'].includes(option));
const env={SKIFF_DAEMON_TEST:'1',SKIFF_TEST_PEER_PORT:port,SKIFF_ROUTE_TEST:'1',SKIFF_TEST_BACKGROUND:'0'};
// Only the isolated pair we just made. Older installations stored the
// same pinned peers and devices, before per-link generations existed.
async function preLinkFixture(base){
 // Windows can still be releasing the test daemon's WAL handles. Only
 // retry the atomic fixture edit, never a browser request or command.
 for(let n=0;;n++){
  try{return writePreLink(base)}
  catch(e){
   if(!win||n===4||![5,6,10].includes(e.errcode&255))throw e;
   await sleep(60*(n+1))
  }
 }
}
function writePreLink(base){
 const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{timeout:2500});
 try{
  db.exec('BEGIN IMMEDIATE');
  const state=JSON.parse(db.prepare("SELECT value FROM meta WHERE key='remote-v1'").get().value);
  const peers=Object.values(state.peers),devices=Object.values(state.devices);
  assert.equal(peers.length,1);assert.equal(devices.length,1);
  assert.ok(peers[0].pk&&peers[0].pairing&&peers[0].link&&devices[0].link);
  delete peers[0].pairing;delete peers[0].link;delete devices[0].link;
  assert.equal(db.prepare("UPDATE meta SET value=? WHERE key='remote-v1'").run(JSON.stringify(state)).changes,1);
  db.exec('COMMIT')
 }finally{db.close()}
}
async function main(){
 let pages=0,clicks=0,styles=0,pixels=0,bypassed=0,client;
 const trap=http.createServer((req,res)=>{
  bypassed++;console.error(here,'unexpected request to viewer');
  res.end('<!doctype html><title>Wrong computer</title>')
 });
 const srv=http.createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.url==='/pixel'){pixels++;return res.writeHead(204).end()}
  if(req.url==='/style'){
   styles++;res.setHeader('Content-Type','text/css');
   return res.end('body{height:3600px;background:#eee}a{color:#123}')
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/login'){clicks++;return res.end('<link rel="stylesheet" href="/style"><label>Password<input type="password"></label>')}
  if(req.url!=='/')return res.writeHead(404).end();
  pages++;res.end('<!doctype html><link rel="stylesheet" href="/style"><main data-fixture="paired"><a href="/login">Login</a><img src="http://127.0.0.1:'+srv.address().port+'/pixel"></main>')
 });
 const f=fixture();
 let daemon;
 try{
  const repo=path.join(f.base,'route-sample');
  fs.mkdirSync(repo);
  cp.execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
  f.register([repo],5);
  const registry=path.join(f.base,'registry.json');
  srv.listen(Number(port)+(win?1:2),'127.0.0.1');await once(srv,'listening');
  trap.listen(Number(port)+(win?2:1),'127.0.0.1');await once(trap,'listening');
  const start=async()=>{
   daemon=cp.spawn(path.join(f.base,'bin',win?'skiffd.exe':'skiffd'),[registry],
    {cwd:f.base,env:{...process.env,...env,SKIFF_RESTART_TEST:f.id},windowsHide:true,stdio:'ignore'});
   await once(daemon,'spawn');client=await connect(f.base,daemon.pid,{daemon,reasons:true})
  };
  await start();
  const remote=args=>client.cmd('remote',args);
  await remote({op:'alias',name:here});
  await remote({op:'catalog',version:2,enable:true,history:[],targets:[],items:[]});
  const {token}=await remote({op:'invite'});
  const peer=await barrier('invite',{token,port:srv.address().port});
  assert.notEqual(srv.address().port,peer.port);
  await remote({op:'join',token:peer.token,name:other,device:here});
  await barrier('joined',true);
  if(!win)for(const who of [here,other])fs.unlinkSync(exchange+'/'+who+'-invite');
  if(option==='--legacy'){
   client.socket.close();
   await f.stopDaemon(daemon.pid);
   daemon=null;
   await preLinkFixture(f.base);
   await start();
   const peers=Object.values((await remote({op:'status'})).peers);
   assert.equal(peers.length,1);
   assert.ok(peers[0].pk&&peers[0].pairing==null&&peers[0].link==null);
   await barrier('legacy',true)
  }
  console.log(here,'test profiles paired');
  // A viewer publishes its own catalog. Run the default-room case in
  // sequence to keep the other machine's isolated conversation available.
  const room=option==='--default';
  const publishRoom=async()=>{
   const root=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
   const scope='p:'+uid(),target=uid(),provider='codex',model='gpt-6.2-sol';
   await remote({op:'catalog',version:2,botSync:1,enable:true,history:[],
    targets:[{id:target,scope,root,name:'sample',group:'Demo',repoOrder:0,repoKey:'git/sample',repoCount:1,choices:[{provider,model}]}],
    items:[{id:uid(),scope,target,name:'Example',mode:5,provider,model,parent:null,prior:null}]})
  };
  if(room){
   if(!win)await publishRoom();
   await barrier('first',true);
   if(!win)await barrier('second',true)
  }
  const checks=await f.phase(JSON.stringify([room?'default':option==='--public'?'public':'pinned',peer.port]),{extra:env,timeout:135000});
  assert.ok(checks.some(c=>c.stage==='sample-login'));
  if(option==='--public')assert.ok(checks.some(c=>c.stage==='public-login'&&c.styled));
  assert.ok(checks.some(c=>c.stage==='paired-command'));
  if(room&&win){await publishRoom();await barrier('second',true)}
  await barrier('done',true);
  assert.equal(bypassed,0);assert.equal(pages,1);assert.equal(clicks,1);assert.equal(styles,2);
  assert.equal(pixels,win?0:1);
  console.log(here,'peer-only requests verified',JSON.stringify({pages,styles,clicks,pixels}))
 }catch(e){
  console.error(here,'peer received',JSON.stringify({pages,styles,clicks,bypassed}));
  publish('error',true);throw e
 }
 finally{
  client?.socket.close();
  srv.closeAllConnections();srv.close();
  trap.closeAllConnections();trap.close();
  if(daemon?.pid&&daemon.exitCode===null)await f.stopDaemon(daemon.pid);
  await f.cleanup()
 }
}
main().catch(e=>{console.error(here,e.message);process.exitCode=1})
