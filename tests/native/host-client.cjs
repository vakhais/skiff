'use strict';
// This test client only receives the temporary registry directory created by fixture().
const {sleep}=require('./fixture.cjs');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
async function connect(base,pid,{toolsErrors=false}={}){
 const file=path.join(base,'registry.daemon.json');
 let endpoint;
 for(let n=0;n<200;n++){
  if(fs.existsSync(file)){
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   if(data.pid===pid){endpoint=data;break}
  }
  await sleep(50)
 }
 if(!endpoint)throw Error('Fixture daemon did not publish its endpoint');
 const {port,token}=endpoint;
 const socket=new WebSocket('ws://127.0.0.1:'+port),requests=new Map(),events=[];
 const cmd=(kind,args={})=>new Promise((resolve,reject)=>{
  const id=randomUUID();
  const timer=setTimeout(()=>reject(Error('local command timeout: '+kind)),kind==='tools'&&args.op==='database'?22000:12000);
  requests.set(id,result=>{clearTimeout(timer);if(result.error)reject(Error('local command failed: '+kind+(toolsErrors&&kind==='tools'?' · '+result.error:'')));else resolve(result)});
  socket.send(JSON.stringify({cmd:{kind,args,id}}))
 });
 const owner=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{socket.close();reject(Error('local daemon hello timeout'))},10000);
  socket.onopen=()=>socket.send(JSON.stringify({hello:{token,from:0}}));
  socket.onmessage=e=>{
   const {welcome,reply,event}=JSON.parse(e.data);
   if(welcome){clearTimeout(timer);resolve(welcome.host)}
   if(reply){requests.get(reply.id)?.(reply.result);requests.delete(reply.id)}
   if(event)events.push(event)
  };
  socket.onerror=()=>{clearTimeout(timer);reject(Error('local daemon unavailable'))}
 });
 return {cmd,events,owner,socket}
}

module.exports={connect}
