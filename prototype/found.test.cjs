'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {foundHtml,createFound}=require('./found.js');
const {sessionHistory,projectSessionRows}=require('./session-sync.js');
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
const item=text=>({items:[{title:'this conversation',kind:'answer',date:'2026-12-01 10:00',parts:[{at:0,text}]}],closed:false});
const turn=()=>new Promise(setImmediate);

// A screen with the groups that are shown, and the rooms that are there.
function screen(answer=async()=>item('secret')){
 const timers=[],shown=new Map(),rooms=new Set(),asked=[];
 const place=(...p)=>{const key=JSON.stringify(p);shown.set(key,{innerHTML:''});rooms.add(p.slice(0,3).join());return key};
 const ui=createFound({esc,icon:()=>'',wait:f=>timers.push(f),body:key=>shown.get(key),
  valid:p=>rooms.has(p.slice(0,3).join()),ask:p=>{asked.push(p);return answer(p)}});
 return {ui,timers,shown,rooms,asked,place,text:key=>shown.get(key).innerHTML,
  isOpen:key=>/<details[^>]* open>/.test(ui.html(...JSON.parse(key)))}
}

test('the group is collapsed and asks for nothing until it is opened',async()=>{
 const s=screen(async()=>item('limit is 5')),key=s.place(null,'s',null,'run');
 assert.ok(s.ui.html(null,'s',null,'run').includes('참고 자료')&&!s.isOpen(key));
 assert.equal(s.asked.length,0);
 await s.ui.toggle(key,true);
 assert.deepEqual(s.asked,[[null,'s',null,'run']]);
 assert.ok(s.text(key).includes('이 대화 · 답변')&&s.text(key).includes('limit is 5'));
 // Drawn again in place it stays open, and is not asked for twice.
 assert.ok(s.isOpen(key));
 s.ui.toggle(key,true);
 assert.equal(s.asked.length,1);
 s.ui.toggle(key,false);
 assert.deepEqual([s.text(key),s.isOpen(key),s.ui.size()],['',false,0]);
});

test('drawing any number of answers keeps nothing',()=>{
 const s=screen();
 for(let i=0;i<500;i++)s.ui.html('mac','room',7,'run-'+i);
 assert.equal(s.ui.size(),0);
});

test('a late answer shows nothing after it was closed, left or shared anew',async()=>{
 for(const leave of [
  (s,key)=>s.ui.toggle(key,false),
  (s,key)=>s.shown.delete(key),
  s=>s.rooms.clear()
 ]){
  let give;
  const s=screen(()=>new Promise(r=>give=r)),key=s.place('mac','s',7,'run'),el=s.shown.get(key);
  const late=s.ui.toggle(key,true);
  await turn();leave(s,key);give(item('secret'));await late;
  assert.ok(!el.innerHTML.includes('secret'));
  assert.deepEqual([s.ui.size(),s.timers.length],[0,0]);
 }
});

test('going away and back collapses it, and the old excerpt is gone',async()=>{
 const s=screen(),key=s.place(null,'s',null,'run');
 await s.ui.toggle(key,true);
 s.shown.delete(key);
 assert.ok(!s.isOpen(key)&&!s.ui.html(null,'s',null,'run').includes('secret'));
 assert.equal(s.ui.size(),0);
 // The timer of the group that was left asks for nothing.
 s.place(null,'s',null,'run');
 await s.timers.pop()();
 assert.equal(s.asked.length,1);
});

test('the same ids under a new share or on another computer are another group',async()=>{
 const s=screen(),key=s.place('mac','s',7,'run');
 await s.ui.toggle(key,true);
 assert.ok(s.text(key).includes('secret'));
 for(const p of [['mac','s',8,'run'],['pad','s',7,'run'],[null,'s',null,'run']]){
  const html=s.ui.html(...p);
  assert.ok(!html.includes('secret')&&!html.includes(' open>'));
 }
});

test('a withdrawn source, a lost connection and a failure drop the excerpt',async()=>{
 const answers=[item('secret'),{items:[],closed:true}];
 const s=screen(async()=>answers.shift()),key=s.place('mac','s',7,'run');
 await s.ui.toggle(key,true);
 await s.timers.pop()();
 assert.ok(!s.text(key).includes('secret')&&s.text(key).includes('볼 수 없어요'));

 for(const end of [t=>t.rooms.clear(),t=>t.fail=true]){
  const t=screen(async()=>{if(t.fail)throw Error('offline');return item('secret')}),k=t.place('mac','s',7,'run');
  await t.ui.toggle(k,true);
  end(t);await t.timers.pop()();
  assert.ok(!t.text(k).includes('secret')&&t.text(k).includes('열 수 없어요'));
  assert.deepEqual([t.ui.size(),t.timers.length],[0,0]);
 }
});

test('excerpts, titles and ids are text, not markup',()=>{
 const html=foundHtml({items:[{title:'<img src=x>',kind:'x',parts:[{text:'<script>1</script>'}]}]},esc);
 assert.ok(!html.includes('<img')&&!html.includes('<script'));
 assert.ok(!screen().ui.html('"><img>','s',1,'r').includes('<img'));
});

test('a shared turn says that there is material, and never which',()=>{
 const rows=sessionHistory([{me:true,runId:'r',text:'q',time:'1'},{runId:'r',text:'a',time:'2',outcome:'completed',found:true}]);
 assert.equal(rows[0].found,true);
 const room={provider:'codex'};
 projectSessionRows(room,rows,[]);
 assert.equal(room.rows[0].found,true);
 // Also while it runs, before a window has saved it.
 const live={provider:'codex'};
 projectSessionRows(live,[],[{run:'n',body:{prompt:'q'}},{run:'n',body:{found:true}}]);
 assert.equal(live.rows[0].found,true);
});
