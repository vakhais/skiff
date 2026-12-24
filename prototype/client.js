'use strict';
// Client core: one connection to a Skiff host (docs/19-remote.md). It does
// not touch the page, so connections to other hosts and the mobile app can
// use it as it is. Commands carry an id made here; after a dropped
// connection they are sent again with the same id and the host runs each
// one once. Events carry a seq; a reconnect asks for those after the last.
//
// A transport opens with connect(from, receive, closed) and resolves with
// {send(frame)} once the host has said welcome. Frames are the host's
// messages: {cmd}, {reply}, {event}, {welcome}.
function hostConnection(transport){
 let link=null,ready=null,last=null,retry=0,timer=0;
 const waiting=new Map(),runs=new Map();
 const busy=()=>waiting.size||runs.size;
 function reconnect(){
  if(timer||!busy())return;
  timer=setTimeout(()=>{timer=0;open().catch(reconnect)},Math.min(5000,250*2**retry++))
 }
 function receive(d){
  if(d.welcome){
   if(last===null)last=d.welcome.head;
   return
  }
  if(d.reply){
   const w=waiting.get(d.reply.id);
   if(!w)return;
   waiting.delete(d.reply.id);
   const r=d.reply.result||{};
   return r.error===undefined?w.resolve(r):w.reject(r.error)
  }
  if(d.event){
   const e=d.event;
   if(last!==null&&e.seq<=last)return;
   last=e.seq;
   if((e.body.catalogChanged||(e.body.remote||e.body.request)&&e.body.prompt)&&typeof remoteUI!=='undefined')remoteUI.hostEvent(e);
   if(e.body.doc&&typeof hostStore!=='undefined')hostStore.changed(e.body.doc);
   if(e.body.conversation&&typeof conversations!=='undefined')conversations.event(e.body.conversation);
   if(e.body.queue&&typeof hostQueue!=='undefined')hostQueue.event(e.body.queue);
   if(e.body.effect&&typeof asks!=='undefined')asks.effect(e.body.effect);
   const r=runs.get(e.body.delegatedFor?.owner||e.run);
   if(!r)return;
   if(r.buffer){r.buffer.push(e);return}
   if(e.body.done)return finish(e.run,e.body.done);
   r.onEvent(e.body)
  }
 }
 function finish(run,done){
  const r=runs.get(run);
  if(!r)return;
  runs.delete(run);
  return done.error===undefined?r.resolve(done.result):r.reject(done.error)
 }
 // Browser RPCs refer to a live frame and control seat. They are not
 // journaled commands. Even a lost reply must not requeue the gesture.
 const peerPage=cmd=>cmd.kind==='tools'&&cmd.args?.op==='pageView'||cmd.kind==='remote'&&cmd.args?.op==='rpc'&&cmd.args.request?.op==='browser';
 const lost='remote_offline: 브라우저 연결이 끊겼습니다. 화면을 다시 확인하세요.';
 function dropFrames(){
  for(const [id,w] of waiting)if(peerPage(w.frame.cmd)){
   waiting.delete(id);w.reject(lost)
  }
 }
 function closed(){link=null;ready=null;dropFrames();reconnect()}
 function open(){
  return ready??=transport.connect(last,receive,closed).then(l=>{
   link=l;retry=0;
   for(const w of waiting.values())link.send(w.frame);
  },e=>{ready=null;dropFrames();throw e})
 }
 function command(kind,args){
  const id=crypto.randomUUID(),frame={cmd:{id,kind,args}};
  if(!link&&peerPage(frame.cmd)&&!['list','frame'].includes((args.request||args).action)){
   open().catch(reconnect);return Promise.reject(lost)
  }
  return new Promise((resolve,reject)=>{
   waiting.set(id,{frame,resolve,reject});
   if(link)link.send(frame);
   else open().catch(reconnect)
  })
 }
 // Resolves with the turn's result when its done event arrives. These are
 // the window's own steps. A message goes through the host's queue.
 function turn(args,onEvent){
  return new Promise((resolve,reject)=>{
   runs.set(args.run,{onEvent,resolve,reject});
   // An older daemon would drop the references and run. It refuses this name.
   command(args.cites?.length?'turnCited':'turn',{...args,internal:true}).then(r=>{if(r.done)finish(args.run,r.done)},e=>{runs.delete(args.run);reject(e)})
  })
 }
 function resume(session,run,onEvent){
  return new Promise((resolve,reject)=>{
   const r={resolve,reject,onEvent,buffer:[]};
   runs.set(run,r);
   command('resume',{session,run}).then(({events,running,waiting})=>{
    let seq=0;
    const past=new Set(events);
    for(const e of [...events,...r.buffer]){
     if(e.seq<=seq)continue;
     seq=e.seq;
     if(e.body.done)return finish(run,e.body.done);
     onEvent(e.body,past.has(e))
    }
    delete r.buffer;
    if(!running&&!waiting)finish(run,{error:'stopped'})
   }).catch(e=>finish(run,{error:String(e)}))
  })
 }
 // A worker turn the host starts after `after` runs succeed, even with no
 // window open. Asking again attaches to the same run instead of a second.
 function follow(after,args,onEvent){
  return command('follow',{after,turn:args}).then(()=>resume(args.session,args.run,onEvent))
 }
 return {command,turn,open,resume,follow}
}
// The host in this app, over Tauri IPC. Only the main window may use it.
function tauriTransport(){
 const invoke=(name,args)=>window.__TAURI__.core.invoke(name,args);
 return {async connect(from,receive,closed){
  const events=new window.__TAURI__.core.Channel();
  events.onmessage=text=>{const d=JSON.parse(text);if(d.closed)closed();else receive(d)};
  receive({welcome:await invoke('host_connect',{from,events})});
  return {send(frame){
   const {id,kind,args}=frame.cmd;
   invoke('host_command',{id,kind,args}).then(result=>receive({reply:{id,result}}),e=>receive({reply:{id,result:{error:String(e)}}}))
  }}
 }}
}
// A host's WebSocket endpoint (remote access, roadmap 2-3).
function socketTransport(url,token){
 return {connect(from,receive,closed){
  return new Promise((resolve,reject)=>{
   const ws=new WebSocket(url);
   let open=false;
   ws.onopen=()=>ws.send(JSON.stringify({hello:{token,from}}));
   ws.onmessage=m=>{
    let d;try{d=JSON.parse(m.data)}catch{return}
    if(d.error){ws.close();return reject(d.error)}
    receive(d);
    if(d.welcome){open=true;resolve({send:frame=>ws.send(JSON.stringify(frame))})}
   };
   ws.onclose=()=>{if(open)closed();else reject('호스트에 연결하지 못했습니다.')}
  })
 }}
}
let localHostConnection=null;
const localHost=()=>localHostConnection??=hostConnection(tauriTransport());
