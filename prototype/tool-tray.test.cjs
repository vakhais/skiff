'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const preference=require('./tool-tray.js');
const code=fs.readFileSync(require.resolve('./tool-tray.js'),'utf8');

function memory(){
 const data=new Map();
 return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}
}
function windowFor(storage){
 const layout={mode:0,tool:0,order:[1,2,3,5,4,0]},chat={uid:'a'};
 const ui={},desktop={enabled:true,child:false,tabs:()=>layout.order};
 const tray=vm.runInNewContext(code+'\ntoolTray',{document:{},storageKey:'sample',localStorage:storage,toolNames:layout.order,ui,desktop,cur:()=>chat,lay:()=>layout});
 return {tray,layout,ui,chat,desktop}
}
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
