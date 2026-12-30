'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const preference=require('./tool-tray.js');
const code=fs.readFileSync(require.resolve('./tool-tray.js'),'utf8');

function memory(){
 const data=new Map();
 return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
}
function windowFor(storage){
 const layout={mode:0,tool:0,order:[1,2,3,5,4,0]},chat={uid:'a'};
 const ui={},desktop={enabled:true,child:false,tabs:()=>layout.order};
 const events={},document={addEventListener:(name,fn)=>events[name]=fn};
 const remoteUI={current:()=>ui.room,peers:()=>({desk:{pairing:'paired'}})};
 const tray=vm.runInNewContext(code+'\ntoolTray',{document,storageKey:'sample',localStorage:storage,toolNames:layout.order,ui,desktop,cur:()=>chat,lay:()=>layout,
  remoteUI,projectHome:()=>ui.home,isArchived:r=>r.archived});
 return {tray,layout,ui,chat,desktop,events}
}
test('a revealed browser survives restart once and does not change the next chat preference',()=>{
 const storage=memory(),a=windowFor(storage);
 a.tray.select(0);a.tray.reveal();a.layout.tool=2;a.tray.capture();
 const b=windowFor(storage);b.tray.start();b.tray.cancelPeer();b.tray.local(b.layout);
 assert.equal(b.layout.tool,2);assert.equal(b.tray.visible(),true);
 b.chat.uid='another';b.tray.local(b.layout);
 assert.equal(b.layout.tool,0);
 assert.equal(storage.data.size,1)
});
test('older workspaces keep their last saved tool without forcing a hidden panel open',()=>{
 const storage=memory();
 preference(storage,'skiff.view.tool.sample',6).set(false,0);
 const b=windowFor(storage);b.layout.tool=2;b.tray.start(true);b.tray.local(b.layout);
 assert.equal(b.layout.tool,2);assert.equal(b.tray.visible(),false)
});
test('never restore a previous chat over a closed, archived or different conversation',()=>{
 for(const skip of ['home','archived','deleted','child','different']){
  const storage=memory(),a=windowFor(storage);
  a.layout.tool=4;a.ui.home=skip==='home';a.chat.archived=skip==='archived';
  a.chat.deleted=skip==='deleted';a.desktop.child=skip==='child';a.tray.capture();
  const b=windowFor(storage);if(skip==='different')b.chat.uid='other';
  b.tray.start();b.tray.local(b.layout);assert.equal(b.layout.tool,0,skip)
 }
});
test('only peer identity and panel state survive, and input cancels a delayed reopen',()=>{
 for(const event of [null,'input','keydown','pointerdown']){
  const storage=memory(),a=windowFor(storage);
  a.ui.room={key:'desk/id/1',session:true,peer:'desk',tool:'files',draft:'private',toolDrafts:{secret:'private'}};
  a.tray.select(5);a.tray.capture();
  assert.doesNotMatch([...storage.data.values()].join(''),/private/);
  const b=windowFor(storage);b.tray.start();b.tray.local(b.layout);
  if(event)b.events[event]();
  assert.equal(b.tray.takePeer('unrelated'),undefined);
  const mark=b.tray.takePeer('desk');
  if(event)assert.equal(mark,undefined);
  else assert.deepEqual({...mark},{uid:'a',open:true,key:'desk/id/1',tool:'files',pairing:'paired'});
  assert.equal(b.tray.takePeer('desk'),undefined)
 }
});
test('only a valid panel and a boolean are persisted, even if the previous entry is corrupt',()=>{
 const store=memory();
 for(const bad of ['{','null','{}','{"open":"false","tool":4}','{"open":true,"tool":6}']){
  store.setItem('k',bad);
  const p=preference(store,'k',6);
  assert.equal(p.current,undefined);
  for(const id of [-1,1.1,6,'4',null])p.set(true,id);
  p.set(1,2);assert.equal(store.getItem('k'),bad)
 }
 const broken={getItem(){throw Error('unavailable')},setItem(){throw Error('full')}};
 const p=preference(broken,'k',6);
 p.set(false,2);assert.deepEqual(p.current,{open:false,tool:2})
});
test('a viewer keeps the last selection across local and peer conversations and restart',()=>{
 const storage=memory(),key='skiff.view.tool.sample';
 const {tray,layout,chat}=windowFor(storage);
 tray.local(layout);assert.equal(tray.visible(),false);
 layout.tool=1;tray.select(1);
 assert.equal(tray.peer('room'),1);assert.equal(tray.visible(),true);
 tray.select(4);chat.uid='b';tray.local(layout);
 assert.equal(layout.tool,4);
 assert.equal(storage.data.size,1);
 assert.deepEqual(JSON.parse(storage.getItem(key)),{open:true,tool:4});
 const open=windowFor(storage);
 open.tray.local(open.layout);assert.equal(open.layout.tool,4);assert.equal(open.tray.visible(),true);
 preference(storage,key,6).set(false,4);
 const closed=windowFor(storage);
 closed.tray.local(closed.layout);assert.equal(closed.layout.tool,4);
 assert.equal(closed.tray.visible(),false);
 assert.equal(closed.tray.peer('other'),4);assert.equal(closed.tray.visible(),false)
});
test('layout presets, explicit sizes, temporarily expanded panes and detached windows stay independent',()=>{
 const storage=memory();
 const {tray,layout,chat,desktop,ui}=windowFor(storage);
 layout.ratio=.46;tray.local(layout);assert.equal(tray.visible(),true);
 tray.select(3);layout.order=layout.order.filter(i=>i!==3);
 chat.uid='b';tray.local(layout);assert.equal(layout.tool,0);
 tray.mode(5);assert.equal(tray.visible(),false);
 ui.expanded=true;assert.equal(tray.visible(),true);
 ui.expanded=false;tray.mode(0);assert.equal(tray.visible(),true);
 desktop.child=true;tray.select(1);assert.equal(tray.visible(),true);
 assert.equal(windowFor(storage).tray.peer('room'),3)
});
