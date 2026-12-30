'use strict';
// node tests/native/build.cjs BROWSER && node tests/native/browser-links.cjs
// Two disposable origins, a target=_blank link and one POST followed by a
// redirect. Nothing navigates to a real account or an external site.
const {fixture}=require('./fixture.cjs');
const {once}=require('node:events'),http=require('node:http'),path=require('node:path'),fs=require('node:fs');
const assert=require('node:assert/strict');
async function main(mode){
 const x=fixture(),servers=[];
 let posts=0,signed=0;
 async function site(handler){
  const server=http.createServer(handler);
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port
 }
 try{
  const front=path.join(x.base,'lab.front');
  fs.mkdirSync(front);x.register([front]);
  const login=await site((req,res)=>{
   if(req.url==='/login'){
    res.writeHead(200,{'Content-Type':'text/html'});
    res.end('<form method="POST" action="/verify"><input name="demo" value="test"></form>'+
      '<script>if(!sessionStorage.sent){sessionStorage.sent="1";setTimeout(()=>document.forms[0].submit(),1700)}</script>');
   }else if(req.url==='/verify'&&req.method==='POST'){
    req.resume();posts++;res.writeHead(303,{Location:home+'/signed-in'}).end()
   }else res.writeHead(404).end()
  });
  const home=await site((req,res)=>{
   if(req.url==='/start'){
    res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'sample=here; HttpOnly; SameSite=Lax'});
    res.end('<a target="_blank" href="'+login+'/login">Login</a>'+
     '<script>if(!sessionStorage.started){sessionStorage.started="1";setTimeout(()=>document.querySelector("a").click(),1300)}</script>')
   }else if(req.url==='/signed-in'&&req.headers.cookie?.includes('sample=here')){
    signed++;res.end('OK')
   }else res.writeHead(404).end()
  });
  const port=new URL(home).port;
  await x.phase(port+'@'+mode,{extra:{SKIFF_BROWSER_PORT:port,SKIFF_TEST_BACKGROUND:mode==='device'&&process.platform==='darwin'?'0':'1'},timeout:55000});
  const prior=signed;
  await x.phase('links-restart@links',{extra:{SKIFF_BROWSER_PORT:port,SKIFF_TEST_BACKGROUND:'1'},timeout:55000});
  assert.equal(signed,prior);
  assert.equal(posts,1);assert.ok(signed>=1);
  console.log('PASS',mode,'isolated native login, one submission, cookie and history')
 }finally{
  for(const s of servers){s.close();s.closeAllConnections()}
  await x.cleanup()
 }
}
main('device').then(()=>main('links')).then(()=>main('legacy')).catch(e=>{console.error(e.message);process.exitCode=1});
