'use strict';
// Start via ./measure-team.ps1 -Scenario Soak
const {fixture}=require('./fixture.cjs');
(async()=>{
 const run=fixture();
 try{
  run.register();
  const quick=process.argv.includes('--quick'),load=process.argv.includes('--load');
  const extra={SKIFF_TEST_BACKGROUND:'1'};
  if(process.platform==='win32'){
   // Keep synthetic timers accurate when WebView2 is intentionally hidden.
   extra.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--disable-background-timer-throttling'
  }
  const samples=await run.phase(quick?'quick':load?'load':'soak',{timeout:2300000,extra});
  const seconds=(samples.find(s=>s.stage==='idle-end').ms-samples.find(s=>s.stage==='idle-start').ms)/1000;
  if(!quick&&!load&&seconds<1800)throw Error('Idle period too short');
  if(samples.filter(s=>s.stage==='cycle').length!==(quick?1:load?12:6))throw Error('Incomplete load');
  await run.phase('restored',{extra});
  console.log('Verified idle seconds',seconds,'and 1000-message restore')
 }finally{await run.cleanup()}
})().catch(e=>{console.error(e);process.exitCode=1});
