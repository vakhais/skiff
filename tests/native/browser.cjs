'use strict';
// Use a running, loopback Skiff Lab. A separate test profile owns all pages,
// projects, commands and images. No live chat or provider credentials needed.
const {fixture}=require('./fixture.cjs'),{create}=require('../../lab/create.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const port=Number(process.argv[2]||5179);
// Only ever launch a fresh headless shell under this fixture, with a random
// local port. Never connect a test to a person's existing browser profile.
async function developerPage(x){
 const exe=process.env.SKIFF_LAB_CHROMIUM;
 if(!exe)return;
 assert.ok(/^chrome-headless-shell(?:\.exe)?$/.test(path.basename(exe)));
 const child=require('node:child_process').spawn(exe,[
  '--user-data-dir='+path.join(x.base,'browser-user-data'),'--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--window-size=1024,768',
  'http://127.0.0.1:'+port+'/'
 ],{stdio:['ignore','ignore','pipe'],windowsHide:true});
 const exited=new Promise(resolve=>child.once('exit',resolve));
 async function stop(){
  if(child.pid&&child.exitCode==null&&!child.signalCode){child.kill();await exited}
 }
 try{
  const id=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('Development browser startup')),18000);
   timer.unref();child.once('error',reject);child.once('exit',()=>reject(Error('Development browser closed')));
   require('node:readline').createInterface({input:child.stderr}).on('line',line=>{
    const match=line.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if(match){clearTimeout(timer);resolve(match[1])}
   })
  });
  return {id,stop}
 }catch(e){await stop();throw e}
}
// After the isolated daemon exits Windows can still be releasing its WAL.
// Retry only this read. The UI actions and the assertions run exactly once.
async function readImages(base){
 for(let n=0;;n++){
  try{
   const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true,timeout:2500});
   try{return db.prepare('SELECT jpeg FROM browser_images').all()}finally{db.close()}
  }catch(e){
   if(process.platform!=='win32'||n===4||![5,6,10].includes(e.errcode&255))throw e;
   await new Promise(resolve=>setTimeout(resolve,60*(n+1)))
  }
 }
}
async function main(){
 assert.ok(Number.isInteger(port)&&port>1024&&port<65536);
 const html=await fetch('http://127.0.0.1:'+port+'/',{redirect:'error',signal:AbortSignal.timeout(8000)});
 assert.ok(html.ok&&/Skiff Lab/i.test(await html.text()),'Start the Skiff Lab site first');
 const x=fixture();let browser;
 try{
  const root=create(path.join(x.base,'lab'));
  x.register([path.join(root,'lab.front'),path.join(root,'lab.api')]);
  const extra={SKIFF_BROWSER_PORT:String(port),...(process.platform==='darwin'?{SKIFF_TEST_BACKGROUND:'1'}:{})};
  if(process.argv[3]!=='draft')browser=await developerPage(x);
  const a=await x.phase(String(port)+(process.argv[3]==='draft'?'@draft':browser?'@'+browser.id:''),{extra,timeout:100000});
  await x.stopDaemon();
  const records=await readImages(x.base);
  assert.equal(records.length,1);
  const bytes=Buffer.from(records[0].jpeg);
  assert.equal(bytes.length,a.find(e=>e.stage==='attached').bytes);
  assert.ok(bytes.length<=1024*1024&&bytes[0]===255&&bytes[1]===216);
  if(process.env.SKIFF_MARK_SAMPLE)fs.writeFileSync(process.env.SKIFF_MARK_SAMPLE,bytes,{flag:'wx'});
  if(process.argv[3]==='draft'){
   await x.phase('resume-mark',{extra,timeout:60000})
  }
  await x.phase('restored',{extra,timeout:60000});
  console.log('Native browser: Skiff Lab page, markup, attachment, isolated recipient and restart passed')
 }finally{try{await browser?.stop()}finally{await x.cleanup()}}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
