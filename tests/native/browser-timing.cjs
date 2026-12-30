'use strict';
// Disposable same-origin pages. The token, the HTTP body and the cookies
// never enter test output. Exercises the same UI handlers as the panel.
const assert=require('node:assert/strict');
function timingSite(){
 let posts=0,logins=0;
 function handle(req,res){
  const html=body=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(body)};
  if(req.url==='/paint'){
   // No label, URL, DOM node or user input changes during this burst.
   html('<style>body{background:black}</style><script>let n=0;setTimeout(()=>{const timer=setInterval(()=>{document.body.style.background="rgb("+(++n*16)+",0,0)";if(n===15)clearInterval(timer)},120)},330)</script>');
   return true
  }
  if(req.url==='/signin'){
   html('<form method="post" action="/verify"><input aria-label="Account" name="account"><input type="password" aria-label="Key" name="key"><button type="submit">Login</button></form>');return true
  }
  if(req.url==='/verify'){
   posts++;let data='';
   req.on('data',c=>data+=c);
   req.on('end',()=>{
    if(req.method!=='POST'||data!=='account=sample&key=fixture')return res.writeHead(403).end();
    res.writeHead(303,{location:'/timing','set-cookie':'fixture=ok; HttpOnly; SameSite=Lax'}).end()
   });return true
  }
  if(req.url==='/timing'){
   if(!req.headers.cookie?.includes('fixture=ok')){res.writeHead(403).end();return true}
   logins++;
   html('<div style="height:2000px"><div style="position:fixed;inset:0 auto auto 0"><button id="tap" onclick="this.textContent=\'Done\';setTimeout(()=>this.textContent=\'Late\',1250)">Tap</button><button id="pos">Y0</button><a href="/signin">Next</a></div></div><script>addEventListener("scroll",()=>document.getElementById("pos").textContent="Y"+Math.round(scrollY))</script>');return true
  }
  return false
 }
 return {handle,check(){assert.equal(posts,3);assert.equal(logins,3)}}
}
async function measure(page,field,here){
 const root='[data-linked-web] ';
 const target=name=>page.locator(root+'.peerTarget[aria-label="'+name+'"]');
 const wait=name=>page.waitForFunction(name=>{
  const b=document.querySelector('[data-linked-web]');
  return b&&!b.hasAttribute('aria-busy')&&[...b.querySelectorAll('.peerTarget')].some(n=>n.getAttribute('aria-label')===name)
 },name);
 async function fill(name,value){
  await target(name).click();
  const edit=page.locator(root+'.peerInput input');
  if(name==='Key')assert.equal(await edit.getAttribute('type'),'password');
  await edit.fill(value);await edit.press('Enter');await wait('Login')
 }
 let sample={};
 const measureTime=async(key,act,expected)=>{
  const t=performance.now();await act();await wait(expected);sample[key]=Math.round(performance.now()-t)
 };
 const wheel=n=>page.locator(root+'.peerImage img').evaluate((img,deltaY)=>img.dispatchEvent(new WheelEvent('wheel',{deltaY,bubbles:true,cancelable:true})),n);
 for(let i=0;i<3;i++){
  sample={};
  await measureTime('navigate',async()=>{
   if(i)return target('Next').click();
   await field.fill('/signin');await field.press('Enter')
  },'Login');
  await fill('Account','sample');await fill('Key','fixture');
  await target('Login').click();
  await measureTime('login',()=>page.locator(root+'[data-web=submit]').click(),'Tap');
  const start=performance.now();
  await measureTime('click',()=>target('Tap').click(),'Done');
  await wait('Late');sample.asyncChange=Math.round(performance.now()-start);
  await measureTime('scroll',()=>wheel(180),'Y180');
  await measureTime('up',()=>wheel(-180),'Y0');
  console.log(here,'timing ms',JSON.stringify(sample))
 }
}
async function animation(page,field,here){
 const image=page.locator('[data-linked-web] .peerImage img');
 await image.evaluate(img=>{
  const c=document.createElement('canvas');c.width=c.height=1;
  const ctx=c.getContext('2d',{willReadFrequently:true});
  window.shades=[];
  img.addEventListener('load',()=>{
   ctx.drawImage(img,0,0,1,1,0,0,1,1);
   const [r,g,b]=ctx.getImageData(0,0,1,1).data;
   if(g<10&&b<10)shades.push(Math.round(r/16))
  })
 });
 await field.fill('/paint');await field.press('Enter');
 await page.waitForFunction(()=>shades.includes(15),null,{timeout:6500});
 const frames=await page.evaluate(()=>[...new Set(shades.filter(n=>n>0))]);
 assert.ok(frames.length>=3,'Expected changing pixels between static screenshots');
 console.log(here,'distinct paints received',frames.length,'of 15, last',frames.at(-1));
 assert.equal(frames.at(-1),15)
}
module.exports={timingSite,measure,animation};