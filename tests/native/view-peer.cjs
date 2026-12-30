'use strict';
// Both computers run the remote smoke build against one private exchange
// directory and a free test port. Only temporary registries are paired.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const [exchange,port]=process.argv.slice(2);
const navigation=process.argv.includes('--navigation');
// A hidden window intentionally pauses the linked browser. Opt in to the
// visible fixture to exercise the viewer's actual address bar and controls.
const viewer=navigation&&process.argv.includes('--viewer-browser');
assert.match(port||'',/^45\d{3}$/);
const {here,other,barrier,publish}=require('./peer-exchange.cjs').exchangeAt(exchange);
async function run(){
 const x=fixture(),folder=path.join(x.base,'sample');
 const extra={SKIFF_TEST_BACKGROUND:'1',SKIFF_TEST_PEER_PORT:port,SKIFF_REAL_PROVIDERS:'0'};
 const phase=pass=>x.phase(here+'-codex-view-'+pass,{extra,timeout:60000,expectWindowClose:pass!=='local'&&!pass.startsWith('nav-')});
 let host,server,site,hits=0,loads=0,writes=0;
 try{
  fs.mkdirSync(folder);x.register([folder],2);
  await phase('seed');
  host=await connect(x.base,x.daemonPid());
  const remote=args=>host.cmd('remote',args);
  const {token}=await remote({op:'invite'});
  assert.ok(token);
  const invitation=await barrier('invite',{token});
  const {id}=await remote({op:'join',token:invitation.token,name:other,device:here});
  assert.ok(id);
  await barrier('joined',true);
  if(here==='Mac')for(const m of [here,other])fs.unlinkSync(exchange+'/'+m+'-invite');
  if(navigation){
   const listen=s=>new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));
   server=require('node:http').createServer((req,res)=>{
    if(req.url==='/example?read=1')hits++;
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end('<title>Sample</title><p>Example</p>')
   });
   await listen(server);
   if(viewer){
    site=require('node:http').createServer((req,res)=>{
     if(req.method!=='GET')writes++;
     res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
     if(req.url==='/form')return res.end('<body><form method="post" action="/save"></form><script>document.forms[0].submit()</script>');
     if(req.url==='/load'){
      loads++;
      return res.end(`<button onclick="this.textContent='Done'">Loading</button>
       <script>fetch('/event',{method:'POST',body:'sample'}).catch(()=>document.querySelector('button').textContent='Ready')</script>`)
     }
     res.end()
    });
    await listen(site);
    extra.SKIFF_TEST_BACKGROUND='0'
   }
   await phase('nav-'+server.address().port+(viewer?'-'+site.address().port:''));
   assert.equal(hits,2,'temporary and registered opens only, no request after cancel');
   if(viewer)assert.equal(loads,2,'open and reopen on the viewer');
   assert.equal(writes,0,'neither automatic submission may reach the server');
   await barrier('nav',true);
   return console.log(here,'native navigation passed',hits)
  }
  for(const pass of ['select','reopen','local']){
   await phase(pass);
   await barrier(pass,true)
  }
  console.log(here,'restored paired browser, then local Git and draft')
 }catch(e){publish('error',true);throw e}
 finally{server?.close();site?.close();host?.socket.close();await x.cleanup()}
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
