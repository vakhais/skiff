'use strict';
// Explicit subscriptions only. Builds with tests/native/build.cjs BROWSER.
// Exercises the same preview, consent UI and timeline as a real desktop.
const {fixture,sleep}=require('./fixture.cjs');
const {connect}=require('./host-client.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
process.env.SKIFF_REAL_PROVIDERS='1';
async function main(){
 const port=Number(process.argv[2]);
 assert.ok(Number.isInteger(port)&&port>1024&&port<65536,'Pass a disposable Lab port');
 const page=await fetch('http://127.0.0.1:'+port+'/',{redirect:'error',signal:AbortSignal.timeout(4000)});
 assert.ok(page.ok&&(await page.text()).includes('<title>Skiff Lab</title>'),'Expected local Skiff Lab');
 const x=fixture();
 let channel,runs=[];
 const extra={SKIFF_BROWSER_PORT:String(port),...(process.platform==='darwin'?{SKIFF_TEST_BACKGROUND:'1'}:{})};
 try{
  x.register(['lab.front','lab.api'].map(name=>{const dir=path.join(x.base,name);fs.mkdirSync(dir);return dir}));
  const checks=await x.phase(port+'@live',{extra,expectWindowClose:true,timeout:160000});
  runs=checks.at(-1).runs;assert.equal(runs.length,2);
  const pid=x.daemonPid();assert.ok(pid);
  channel=await connect(x.base,pid);
  // Read events only. Neither step execution nor approval runs here.
  const start=Date.now(),pictures=new Set();
  for(const r of runs){
   let log;
   do{
    log=await channel.cmd('resume',r);
    if(!log.running&&!log.waiting)break;
    await sleep(400)
   }while(Date.now()-start<120000);
   const bodies=log.events.map(e=>e.body);
   assert.ok(bodies.some(e=>e.done?.result),'Turn did not finish with desktop closed');
   assert.equal(bodies.filter(e=>e.toolLookup?.action==='submit').length,1);
   const images=bodies.filter(e=>e.browserSnapshot);
   assert.equal(images.length,1);pictures.add(images[0].browserSnapshot.browserImage)
  }
  assert.equal(pictures.size,2);
  channel.socket.close();channel=null;
  console.log('Both host turns completed after window exit. Exactly one Lab login and capture per role.');
  await x.phase('recover@live',{extra,timeout:90000});
  assert.equal(x.daemonPid(),pid);
  console.log('Native browser: two real actors, independent preview, closed app and restored results passed')
 }finally{
  if(channel){
   for(const {run} of runs)await channel.cmd('cancel',{run}).catch(()=>{});
   channel.socket.close()
  }
  await x.cleanup()
 }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
