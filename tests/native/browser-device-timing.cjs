'use strict';
// Local pin benchmark. Use the same harness on both versions. On the old
// image surface we drive the controls in the panel. On a native surface
// the sample itself drives the controls. No input automation outside it.
const {fixture}=require('./fixture.cjs');
const {once}=require('node:events'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
async function main(){
 const x=fixture(),samples=[];
 let posts=0,logins=0;
 const server=http.createServer((req,res)=>{
  const html=body=>res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(body);
  const next='<a id="next" href="/signin">Next</a>';
  const start='sessionStorage.t=Date.now();document.querySelector("#next").click()';
  const paint='const paint=()=>new Promise(r=>requestAnimationFrame(r));';
  const run=script=>process.env.SKIFF_OLD_SURFACE==='1'?'':'<script>(async()=>{'+paint+script+'})()</script>';
  if(req.url==='/entry'){
   html(next+run('await paint();await paint();'+start))
  }else if(req.url==='/signin'){
   html('<form method="post" action="/verify"><input type="password" name="key" value="fixture"><button>Login</button></form>'+
    run('await paint();sessionStorage.nav=Date.now()-sessionStorage.t;await paint();sessionStorage.t=Date.now();document.querySelector("button").click()'))
  }else if(req.url==='/verify'&&req.method==='POST'){
   posts++;let body='';
   req.on('data',s=>body+=s);req.on('end',()=>{
    if(body!=='key=fixture')return res.writeHead(403).end();
    res.writeHead(303,{'Set-Cookie':'qa=ok; HttpOnly; SameSite=Lax',Location:'/ok'}).end()
   })
  }else if(req.url==='/ok'&&req.headers.cookie?.includes('qa=ok')){
   logins++;
   html('<div style="height:3000px"><div style="position:fixed"><button id="tap" onclick="this.textContent=\'Done\'">Tap</button><button id="pos">Y0</button>'+next+'</div></div>'+
    '<script>addEventListener("scroll",()=>document.querySelector("#pos").textContent="Y"+Math.round(scrollY))</script>'+
    run('await paint();const login=Date.now()-sessionStorage.t,navigate=Number(sessionStorage.nav);await paint();'+
        'let t=Date.now();document.querySelector("#tap").click();await paint();const click=Date.now()-t;if(document.querySelector("#tap").textContent!=="Done")return;'+
        't=Date.now();scrollBy(0,180);do{await paint()}while(document.querySelector("#pos").textContent!=="Y180");const scroll=Date.now()-t;'+
        'const r=await fetch("/observe?"+[navigate,login,click,scroll].join(","));if(await r.text()==="end"){location.href="/finished";return}'+start))
  }else if(/^\/observe\?\d+,\d+,\d+,\d+$/.test(req.url)){
   const [navigate,login,click,scroll]=req.url.split('?')[1].split(',').map(Number);
   samples.push({navigate,login,click,scroll});
   res.end(samples.length===3?'end':'continue')
  }else if(req.url==='/finished')html('Done');
  else res.writeHead(404).end()
 });
 try{
  const front=path.join(x.base,'lab.front');fs.mkdirSync(front);x.register([front]);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=String(server.address().port);
  await x.phase(port+'@device-time',{extra:{SKIFF_BROWSER_PORT:port,SKIFF_TEST_BACKGROUND:'0'},timeout:60000});
  assert.equal(posts,3);assert.equal(logins,3);
  if(process.env.SKIFF_OLD_SURFACE!=='1')assert.equal(samples.length,3);
  console.log('PASS local device',JSON.stringify(samples))
 }finally{
  server.close();server.closeAllConnections();await x.cleanup()
 }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
