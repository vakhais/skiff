'use strict';
// Pictures of a fixture's own window at the stages its smoke script names
// (`capture`). It talks only to the WebView2 profile the fixture made.
const fs=require('node:fs'),path=require('node:path');
const {sleep}=require('./fixture.cjs');
const sizes=[[1366,820],[1440,900],[1920,1080],[2560,1440]];
// Rows and dialogs that also have to fit a narrow window.
const narrow=[[1440,900],[390,844]];
const extra={WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-background-timer-throttling'};
async function connect(base){
 const [port]=fs.readFileSync(path.join(base,'webview','EBWebView','DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
 if(!/^\d+$/.test(port))throw Error('Bad test port');
 const pages=await (await fetch('http://127.0.0.1:'+port+'/json')).json(),page=pages.find(p=>p.type==='page'&&p.url.includes('tauri.localhost'));
 const socket=new WebSocket(page.webSocketDebuggerUrl),waiting=new Map();let id=0;
 await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=no});
 socket.onmessage=e=>{const m=JSON.parse(e.data);waiting.get(m.id)?.(m);waiting.delete(m.id)};
 const send=(method,params={})=>new Promise(ok=>{waiting.set(++id,ok);socket.send(JSON.stringify({id,method,params}))});
 const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.result.value;
 const size=async(width,height)=>{await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await sleep(250)};
 const picture=async()=>Buffer.from((await send('Page.captureScreenshot',{format:'png',fromSurface:true})).result.data,'base64');
 return {send,evaluate,size,picture,close:()=>socket.close()}
}
async function shots(base,dir,name,at=name.startsWith('limit-')?narrow:sizes,parts='.liveComposer,.queue,.queueHead,.queueRow,.compFoot,.recoverRow,.dialogContent'){
 const {send,evaluate,size,picture,close}=await connect(base);
 try{
  for(const [width,height] of at){
   await size(width,height);
   // A menu closes when the window changes its size.
   if(name.startsWith('limit-menu')){await evaluate(`document.querySelector('[role="menuitem"]')||document.querySelector('.recoverRow [aria-haspopup]').click()`);await sleep(250)}
   const over=await evaluate(`[...document.querySelectorAll('${parts}')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.className)`);
   console.log('layout',name,width+'x'+height,JSON.stringify(over));
   fs.writeFileSync(path.join(dir,name+'-'+width+'.png'),await picture())
  }
  await send('Emulation.clearDeviceMetricsOverride')
 }finally{await evaluate(`window.captured=${JSON.stringify(name)}`).catch(()=>{});close()}
}
module.exports={extra,connect,shots};
