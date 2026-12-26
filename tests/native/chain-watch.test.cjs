'use strict';
// node --test tests/native/chain-watch.test.cjs (no app or agent needed)
const {test}=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process');
const {watch}=require('./chain.cjs');
const {connect}=require('./host-client.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');

function ended(code,complete,profiles=[]){
 const script=`process.once('message',()=>{
  process.send({app:{id:'preview',pid:555}});
  process.send({app:{id:'preview',pid:null}});
  if(${!!profiles.length})process.send({app:{id:'viewer',pid:123}});
  process.send({phase:'5 / reconnect viewer',complete:${complete}},()=>process.exit(${code}))
 })`;
 const child=cp.spawn(process.execPath,['-e',script],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 return watch(child,profiles)
}
test('an abrupt exit after step 5 reports the last phase and preserves exit 127',async()=>{
 await assert.rejects(ended(127,false),{exitCode:127,message:/5 \/ reconnect viewer .*code 127/})
});
test('after a runner crash the supervisor reaps only its still-open window',async()=>{
 const stopped=[];
 const profiles=['preview','viewer'].map(id=>({id,stopWindow:async pid=>stopped.push([id,pid])}));
 await assert.rejects(ended(127,false,profiles),{exitCode:127,message:/window pid 123/});
 assert.deepEqual(stopped,[['viewer',123]])
});
test('exit 0 without the final assertion is not a pass',async()=>{
 await assert.rejects(ended(0,false),{exitCode:1,message:/code 0/})
});
test('a complete check needs a clean exit',async()=>{
 await ended(0,true);
 await assert.rejects(ended(1,true),{exitCode:1,message:/code 1/})
});
test('only a failed hello to the same daemon is repeated, never a command',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'skiff-hello-')),file=path.join(base,'registry.daemon.json');
 const daemon={exitCode:null},original=Object.getOwnPropertyDescriptor(globalThis,'WebSocket');
 t.after(()=>{
  if(original)Object.defineProperty(globalThis,'WebSocket',original);else delete globalThis.WebSocket;
  fs.unlinkSync(file);fs.rmdirSync(base)
 });
 let changed=false,closed=0,hellos=0,commands=0;
 const publish=token=>fs.writeFileSync(file,JSON.stringify({pid:123,port:7777,token}));
 publish('test');
 globalThis.WebSocket=class{
  constructor(){queueMicrotask(()=>this.onopen())}
  close(){closed++}
  send(data){
   const {hello,cmd}=JSON.parse(data);
   if(hello){
    if(changed)publish('changed');
    if(++hellos===1||changed)return this.onerror({error:{code:'ECONNRESET'}});
    this.onmessage({data:JSON.stringify({welcome:{host:'fixture'}})})
   }else{
    commands++;
    this.onmessage({data:JSON.stringify({reply:{id:cmd.id,result:{error:'test refusal'}}})})
   }
  }
 };
 const client=await connect(base,123,{daemon});
 await assert.rejects(client.cmd('plan'),/local command failed/);
 client.socket.close();
 assert.deepEqual([hellos,commands,closed],[2,1,2]);
 changed=true;
 await assert.rejects(connect(base,123,{daemon}),/changed during hello/);
 assert.deepEqual([hellos,commands,closed],[3,1,3])
});
