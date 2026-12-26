'use strict';
// This test client only receives the temporary registry directory created by fixture().
const {sleep}=require('./fixture.cjs');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
// `reasons`: a refusal is what the host said, for checks that compare it.
async function connect(base,pid,{toolsErrors=false,reasons=false,daemon}={}){
 const file=path.join(base,'registry.daemon.json');
 const alive=()=>{
  if(daemon&&(daemon.failure||daemon.exitCode!==null||daemon.signalCode)){
   throw daemon.failure||Error('Test daemon ended during startup: code '+daemon.exitCode+', signal '+daemon.signalCode)
  }
 };
 let endpoint;
 for(let n=0;n<200;n++){
  alive();
  if(fs.existsSync(file)){
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   if(data.pid===pid){endpoint=data;break}
  }
  await sleep(50)
 }
 if(!endpoint)throw Error('Fixture daemon did not publish its endpoint');
 // A newly published endpoint can drop its first connection on restart.
 // Only the read-only hello can be tried again, on this same process.
 for(let n=0;;n++){
  alive();
  try{return await hello(endpoint,toolsErrors,reasons)}
  catch(e){
   alive();
   if(!daemon||!e.beforeWelcome||n>=2)throw e;
   console.error('Test daemon '+pid+' hello '+(n+1)+' failed: '+e.message);
   await sleep(100*(n+1));
   const current=JSON.parse(fs.readFileSync(file,'utf8'));
   if(current.pid!==pid||current.port!==endpoint.port||current.token!==endpoint.token)throw Error('Fixture daemon changed during hello')
  }
 }
}
async function hello({port,token},toolsErrors,reasons){
 const socket=new WebSocket('ws://127.0.0.1:'+port),requests=new Map(),events=[];
 const cmd=(kind,args={})=>new Promise((resolve,reject)=>{
  const id=randomUUID();
  const timer=setTimeout(()=>reject(Error('local command timeout: '+kind)),kind==='tools'&&args.op==='database'?22000:12000);
  requests.set(id,result=>{clearTimeout(timer);if(result.error)reject(Error(reasons?result.error:'local command failed: '+kind+(toolsErrors&&kind==='tools'?' · '+result.error:'')));else resolve(result)});
  socket.send(JSON.stringify({cmd:{kind,args,id}}))
 });
 const owner=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('local daemon hello timeout')),10000);
  socket.onopen=()=>socket.send(JSON.stringify({hello:{token,from:0}}));
  socket.onmessage=e=>{
   const {welcome,reply,event}=JSON.parse(e.data);
   if(welcome){clearTimeout(timer);resolve(welcome.host)}
   if(reply){requests.get(reply.id)?.(reply.result);requests.delete(reply.id)}
   if(event)events.push(event)
  };
  const lost=reason=>{clearTimeout(timer);reject(Object.assign(Error('local daemon unavailable: '+reason),{beforeWelcome:true}))};
  socket.onerror=e=>lost(e.error?.cause?.code||e.error?.code||'websocket error');
  socket.onclose=e=>lost('closed '+e.code)
 }).catch(err=>{socket.close();throw err});
 return {cmd,events,owner,socket}
}

module.exports={connect}
