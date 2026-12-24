'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {textPlaces,turnParts,messageParts,quoteBlock,createFind}=require('./find.js');
test('search folds retries across the loaded boundary only after the original is confirmed',async()=>{
 const {findFirstIds,findTurnParts}=require('./find.js'),{requestTrail}=require('./recovery.js');
 const a={run:'a',prompt:'검사',text:'검사 실패'},b={run:'b',prompt:'검사',text:'검사 통과',attempt:{first:'a',unsent:['a']}};
 const trail=requestTrail([a,b]),tail=requestTrail([b]);
 assert.deepEqual(findTurnParts(a,trail),[['prompt','검사']]);
 assert.deepEqual(findTurnParts(b,trail),[['text','검사 통과']]);
 assert.deepEqual(findFirstIds([a,b,b]),['a']);
 const finder=createFind({hot:(_,seen)=>[{row:'b',parts:findTurnParts(b,tail,seen)}],
  cold:{more:()=>true,bound:()=>1,read:async()=>({repeats:['a'],total:1,first:0,matches:[{row:'a',part:'prompt',at:0}]})}});
 assert.equal((await finder.set('검사')).part,'prompt');
 assert.equal((await finder.step(1)).part,'text');
 assert.equal(finder.status().total,2);
 assert.equal((await finder.step(1)).row,'a')
});
const tick=()=>new Promise(r=>setImmediate(r));
const {readFindPage}=require('./find-page.js');

test('a deep jump reads just the neighborhood and never borrows rows into a live session',async()=>{
 const s={uid:'A',messages:[{text:'last'}]},calls=[];
 const local={offset:()=>5000,window:async(t,end,limit)=>{
  assert.equal(t,s);calls.push([end,limit]);
  const count=Math.min(limit,t.short?1:24);
  return {start:end-count,messages:Array.from({length:count},(_,i)=>({text:String(end-count+i)}))}
 }};
 const hit=await readFindPage({s},{row:17},null,0,local);
 assert.equal(hit.items.get(17).text,'17');
 assert.deepEqual(calls,[[30,24]]);
 const before=await readFindPage({s},null,hit,-1,local);
 const after=await readFindPage({s},null,hit,1,local);
 assert.equal(before.last+1,hit.first);assert.equal(after.first,hit.last+1);
 s.short=true;
 const huge=await readFindPage({s},{row:1},null,0,local);
 assert.equal(huge.items.get(1).text,'1');
 assert.ok(calls.every(([end,limit])=>end<60&&limit<=24));
 assert.deepEqual(s.messages,[{text:'last'}])
});
test('a paired jump uses the exact saved turn, a changed start or missing hit is rejected',async()=>{
 const room={id:'s',start:7,provider:'codex',rows:[],historyBefore:730},place={row:'r',rev:58};
 const read=async(r,q)=>{
  assert.equal(q.op,'earlier');assert.equal(q.before,59);
  return {history:[{run:'r',text:'abc'}],start:7,historyBefore:35,historyAfter:58}
 };
 const prev=await readFindPage({room},place,null,0,null,read);
 assert.equal(prev.items.get('r').text,'abc');
 await assert.rejects(readFindPage({room},{...place,row:'gone'},null,0,null,read));
 room.start=8;await assert.rejects(readFindPage({room},place,null,0,null,read));
 assert.equal(room.rows.length,0);assert.equal(room.historyBefore,730)
});
test('an explicitly selected global hit locates the exact part in the stored prefix even before the last page',async()=>{
 let asked;
 const f=createFind({hot:()=>[],cold:{auto:false,more:()=>true,bound:()=>700,read:async({seek})=>{
  asked=seek;return {total:2000,first:32,matches:[{...seek,rev:32}]}
 }}});
 await f.set('한글');assert.equal(asked,undefined);
 const p={row:'r',part:'steer:abc',at:2};
 assert.equal((await f.set('한글',p)).row,'r');
 assert.deepEqual(asked,p);assert.equal(f.status().index,32);
 assert.equal(await f.set('한글',{row:'other'}).then(r=>r.row),'other')
});

// A conversation of `rows` whose part before `offset` is only in the store.
function chat(rows,offset,{auto=true,limit=200}={}){
 const c={rows,offset,calls:[],wait:null,fail:false};
 c.model=createFind({limit,
  hot:bound=>c.rows.map((text,row)=>({row,parts:[['text',text]]})).filter(x=>x.row>=(bound??c.offset)),
  cold:{auto,more:()=>c.offset>0,bound:()=>c.offset,lost:b=>c.offset>b,near:()=>c.near,
   read:async args=>{
    c.calls.push(args);
    if(c.wait)await c.wait;
    if(c.fail)throw Error('revoked');
    const all=c.rows.slice(0,args.bound).flatMap((text,row)=>textPlaces(text,args.text).map(at=>({row,part:'text',at})));
    const first=args.skip??Math.max(0,all.length-args.limit);
    return {total:all.length,first,matches:all.slice(first,first+args.limit)}
   }}});
 return c
}
test('offsets are those of the original text, in the same way as on the host',()=>{
 assert.deepEqual(textPlaces('재시도 😀 재시도','재시'),[0,7]);
 assert.deepEqual(textPlaces('a100%_100%_','100%_'),[1,6]);
 assert.deepEqual(textPlaces('aaaa','AA'),[0,2]);
 assert.deepEqual(textPlaces('İİ OK','ok'),[3]);
 assert.deepEqual(textPlaces('abc','  '),[])
});
test('only what is on screen is searched',()=>{
 assert.deepEqual(messageParts({text:'a',activity:[{output:'tool'}],steers:[{id:'1',text:'back',status:'returned'},{id:'2',text:'sent',status:'sent'}]}),[['text','a'],['steer:2','sent']]);
 assert.deepEqual(turnParts({prompt:'q',text:'x',error:'x',files:['f']}),[['prompt','q'],['text','x']])
});
test('steps go round over the stored and the loaded part, one page at a time',async()=>{
 const c=chat(Array.from({length:9},(_,i)=>'찾기 '+i),7,{limit:3});
 await c.model.set('찾기');
 assert.deepEqual(c.model.status(),{total:9,index:7,pending:false,busy:false,failed:false});
 const seen=[];
 for(let i=0;i<9;i++)seen.push((await c.model.step(-1)).row);
 assert.deepEqual(seen,[6,5,4,3,2,1,0,8,7]);
 assert.ok(c.calls.every(x=>x.limit===3));
 // The boundary moves when older rows are loaded. Nothing counts twice.
 c.offset=2;c.model.refresh();
 assert.equal(c.model.status().total,9)
});
test('a stream keeps the current place, and its words may come in pieces',async()=>{
 const c=chat(['재시도','답 재'],0);
 const first=await c.model.set('재시');
 assert.equal(c.model.status().total,1);
 c.rows[1]+='시도 재시도';c.model.refresh();
 assert.deepEqual([c.model.now(),c.model.status().total,c.model.status().index],[first,3,0]);
 c.rows[0]='바뀜';c.model.refresh();
 assert.equal(c.model.now(),null)
});
test('another computer is asked at the first Enter and not before',async()=>{
 const c=chat(['재시도 옛','중간','재시도 새'],2,{auto:false});
 await c.model.set('재');await c.model.set('재시도');c.model.refresh();
 assert.equal(c.calls.length,0);
 assert.deepEqual([c.model.status().total,c.model.status().pending],[1,true]);
 await c.model.step(1);
 assert.equal(c.calls.length,1);assert.equal(c.calls[0].text,'재시도');
 assert.deepEqual([c.model.now().row,c.model.status().total,c.model.status().pending],[2,2,false]);
 assert.equal((await c.model.step(1)).row,0);assert.equal(c.calls.length,1)
});
test('late, refused and foreign answers leave nothing',async()=>{
 const c=chat(['비밀 하나','비밀 둘'],1,{auto:false});
 let open;c.wait=new Promise(r=>{open=r});
 await c.model.set('비밀');
 const late=c.model.step(1);await tick();
 await c.model.set('다른');open();
 assert.equal(await late,null);
 assert.deepEqual([c.model.status().total,c.model.now()],[0,null]);
 c.wait=null;c.fail=true;
 await c.model.set('비밀');await c.model.step(1);
 assert.deepEqual([c.model.status().total,c.model.status().failed],[1,true]);
 c.fail=false;await c.model.step(1);
 assert.equal(c.model.status().total,2);
 await c.model.step(1);assert.equal(c.model.now().cold,true);
 // The connection ends: the stored places go, also the current one.
 c.offset=2;c.rows.push('비밀 셋');c.model.refresh();
 assert.deepEqual([c.model.now(),c.model.status().total],[null,1])
});
test('only one transcript scan per refresh, including the first match from a stream',async()=>{
 let scans=0,body='글';
 const f=createFind({hot:()=>{scans++;return [{row:5,parts:[['text',body]]}]},cold:{more:()=>false}});
 await f.set('일치');assert.equal(f.status().total,0);
 body+=' 일치';f.refresh();assert.equal(f.now().row,5);
 const p=f.now();body+=' 일치 일치';scans=0;f.refresh();f.status();f.places();
 assert.equal(f.status().total,3);assert.equal(f.now(),p);assert.equal(scans,1)
});
test('a quote is marked in every line',()=>{
 assert.equal(quoteBlock('a\n\nb ','대화 · 10:00'),'> a\n>\n> b\n> — 대화 · 10:00')
});

function panel(){
 const room={peer:'mac',id:'r',start:5,session:true,name:'원격',scope:'p:1',host:'Mac'},draft=[],notes=[],calls=[];
 const s={uid:'s',name:'로컬',provider:'codex',messages:[{text:'로컬 본문',time:'10:00',steers:[{id:'x',text:'추가 지시',status:'sent'}]}]};
 const t={copied:[],ids:()=>[...t.peer.rows(null,'재시도').found.join('').matchAll(/data-hit="(@\d+)"/g)].map(x=>x[1]),room,s,draft,notes,calls,rooms:[room],off:false,private:new Set(),shared:false,reply:async()=>({hits:[],next:null}),passage:async()=>({text:'본문',start:5})};
 const ui=t.ui={modal:'search',filter:'재시도',checked:[],quoteTo:null};
 const ctx={ui,requestTrail:()=>({repeats:()=>false,folded:new Set()}),isArchived:r=>r.chatRevision>0,document:{addEventListener(){}},setTimeout,clearTimeout,state:{sessions:[s]},esc:String,ic:()=>'',marked:x=>x,btn:(go,html)=>'['+go+']'+html,
  palItem:(go,a,name,q,o)=>go+'|'+name+'|'+o.tail,updateHits(){t.painted=(t.painted||0)+1},searchActions(){},toast:x=>notes.push(x),closeModal(){ui.modal=''},
  localRoot:()=>({id:'x'}),chatMemory:{offset:()=>0,at:async(s,pos)=>s.messages[pos],passage:async(s,q)=>{calls.push([s.uid,q.pos,q.part,q.version]);if(q.version!=='v1')throw Error('changed')}},skiffMenus:{copy:x=>t.copied.push(x)},perform:async()=>{},
  remoteUI:{current:()=>t.active,rooms:()=>t.rooms,offline:()=>t.off,searches:p=>p==='mac',title:r=>r.name,keyOf:r=>r.id,machine:()=>'PC',isPrivate:x=>t.private.has(x.uid),sharesLocal:()=>t.shared,
   search:(peer,q)=>{calls.push([peer,q.text,q.next]);return t.reply(q)},read:(r,q)=>{calls.push([r.id,q.op,q.run]);return t.passage()}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'find.js'),'utf8')+';this.out=[peerSearch,chatFind]',ctx);
 const [peer,find]=ctx.out;
 find.alive=()=>!t.gone;find.insert=(to,text)=>{draft.push([to,text]);return true};
 return Object.assign(t,{peer})
}
const hit={session:'r',start:5,run:'one',part:'text',at:0,count:1,version:'v',text:'재시도 본문'};
test('a computer gets the words only when it is chosen',async()=>{
 const t=panel();
 assert.deepEqual([...t.peer.rows(null,'재시도').sources],['searchPeer:mac|Mac|']);
 assert.equal(t.calls.length,0);
 // An empty page of a long search goes on by itself.
 const pages=[{hits:[],next:{session:'r',skip:0}},{hits:[hit],next:null}];
 t.reply=async()=>pages.shift();
 await t.peer.run('mac');
 assert.equal(t.calls.length,2);
 assert.equal(t.peer.rows(null,'재시도').found.length,1);
 assert.equal(t.peer.rows(null,'재시').found.length,0);
 assert.equal(t.peer.rows({rooms:[]},'재시도').found.length,0)
});
test('results end with the access, also those on their way',async()=>{
 const t=panel();
 t.reply=async()=>({hits:[hit],next:null});
 await t.peer.run('mac');
 t.rooms=[{...t.room,start:6}];t.peer.check();
 t.rooms=[t.room];
 assert.equal(t.peer.rows(null,'재시도').found.length,0);
 for(const end of [()=>{t.rooms=[]},()=>{t.off=true;t.peer.check()},()=>{t.ui.modal=''},()=>{t.ui.filter='다른'},()=>t.peer.clear()]){
  Object.assign(t,{rooms:[t.room],off:false});t.ui.modal='search';t.ui.filter='재시도';t.peer.clear();
  let open;t.reply=()=>new Promise(r=>{open=r});
  const run=t.peer.run('mac');end();open({hits:[hit],next:null});await run;
  Object.assign(t,{rooms:[t.room],off:false});t.ui.modal='search';
  assert.equal(t.peer.rows(null,'재시도').found.length,0,String(end))
 }
});
test('a quote goes to the first draft, if both sides still allow it',async()=>{
 const t=panel();
 t.reply=async()=>({hits:[hit],next:null});
 const ready=async(to,checked)=>{
  t.ui.modal='search';t.peer.clear();await t.peer.run('mac');const ids=t.ids();
  t.peer.local('0-0',t.s,0,'로컬 본문');
  t.ui.quoteTo=to;t.ui.checked=checked.map(id=>id==='@0'?ids[0]:id);t.draft.length=t.notes.length=0
 };
 const here={key:'s',s:t.s},there={key:'r',room:t.room};
 await ready(there,['@0']);await t.peer.quote();
 assert.deepEqual(t.draft,[[there,'> 본문\n> — 원격 · Mac']]);
 // Shared with others here: text of the other computer stays out.
 t.shared=true;await ready(here,['@0']);const n=t.calls.length;await t.peer.quote();
 assert.deepEqual([t.draft.length,t.notes.length,t.calls.length],[0,1,n]);
 t.shared=false;await ready(here,['@0']);await t.peer.quote();assert.equal(t.draft.length,1);
 // Private text does not leave its conversation.
 t.private.add('s');await ready(there,['0-0']);await t.peer.quote();assert.equal(t.draft.length,0);
 await ready(here,['0-0']);await t.peer.quote();assert.equal(t.draft.length,1);
 // Withdrawn, or another conversation, while the text was on its way.
 for(const end of [()=>{t.rooms=[]},()=>{t.gone=true}]){
  Object.assign(t,{rooms:[t.room],gone:false});await ready(there,['@0']);
  let open;t.passage=()=>new Promise(r=>{open=r});
  const run=t.peer.quote();await tick();end();open({text:'본문',start:5});await run;
  assert.deepEqual([t.draft.length,t.notes.length],[0,1])
 }
});
async function two(){
 const t=panel(),b={...t.room,id:'b',name:'B'};
 t.both=[t.room,b];t.rooms=t.both;
 t.reply=async()=>({hits:[hit,{...hit,session:'b'}],next:null});
 await t.peer.run('mac');
 return t
}
test('a selection never moves to another message',async()=>{
 const t=await two(),[a,b]=t.ids();
 t.ui.checked=[a];
 t.rooms=[t.both[1]];t.peer.check();
 assert.deepEqual([t.ids(),t.ui.checked],[[b],[]]);
 // The old id means nothing, even when a click on the old row comes late.
 t.ui.checked=[a];await t.peer.copy();
 assert.deepEqual([t.copied,t.notes.length],[[],1]);
 t.rooms=t.both;t.peer.clear();await t.peer.run('mac');
 assert.ok(!t.ids().includes(a)&&!t.ids().includes(b))
});
test('a copy of two is refused when either changes during the reads',async()=>{
 for(const end of [t=>{t.rooms=[t.both[1]]},t=>{t.off=true},t=>{t.ui.checked=[]},t=>{t.ui.modal=''},t=>{t.peer.clear()},t=>{t.peer.typed('다른');t.peer.typed('재시도')}]){
  const t=await two(),open=[];
  t.ui.checked=t.ids();t.passage=()=>new Promise(r=>open.push(r));
  const run=t.peer.copy();await tick();
  open[0]({text:'가',start:5});await tick();end(t);open[1]({text:'나',start:5});await run;
  assert.deepEqual(t.copied,[],String(end))
 }
 const t=await two();t.ui.checked=t.ids();await t.peer.copy();
 assert.deepEqual(t.copied,['본문\n\n본문'])
});
test('a local selection keeps its conversation, part and text',async()=>{
 const t=panel(),copy=async(part,text,change=()=>{},version)=>{
  t.peer.clear();t.copied.length=0;t.peer.local('0-0',t.s,0,text,part,version);t.ui.checked=['0-0'];
  const run=t.peer.copy();change();await run;return [...t.copied]
 };
 const m=t.s.messages[0];
 assert.deepEqual(await copy('steer:x','추가 지시'),['추가 지시']);
 // A stored excerpt stands for the whole part, as long as that is the same.
 assert.deepEqual(await copy('text','본문',undefined,'v1'),['로컬 본문']);
 assert.deepEqual(await copy('steer:x','지시',undefined,'v1'),['추가 지시']);
 assert.deepEqual(t.calls.at(-1),['s',0,'steer:x','v1']);
 assert.deepEqual(await copy('text','본문',undefined,'v0'),[]);
 assert.deepEqual(await copy('text','본문'),[]);
 assert.deepEqual(await copy('text','로컬 본문',()=>{t.s.messages=[{text:'바뀜'}]}),[]);
 t.s.messages=[m];
 assert.deepEqual(await copy('text','로컬 본문',()=>{t.s.deleted=true}),[]);
 t.s.deleted=false;t.peer.clear();
 t.peer.local('0-0',t.s,0,'로컬 본문');t.ui.checked=['0-0'];
 t.peer.local('0-0',{uid:'other'},0,'다른');
 assert.deepEqual(t.ui.checked,[])
});
test('loaded remote hits are local until confirmation and keep checked identity across a page',async()=>{
 const t=panel(),turn={text:'재시도 본문',run:'one'},a=t.active={...t.room,rows:[turn,{worker:'2',text:'재시도 숨김'}],turns:new Map([['one',turn]])};
 const ids=t.ids();assert.equal(ids.length,1);
 assert.equal(t.calls.length,0);
 t.ui.checked=ids;
 t.reply=async()=>({hits:[hit],next:null});
 await t.peer.run('mac');
 assert.deepEqual(t.ids(),ids);assert.equal(t.calls.length,1);
 assert.deepEqual(t.ui.checked,ids);
 t.passage=async()=>({text:'다른 메시지',start:5});await t.peer.copy();
 assert.deepEqual(t.copied,[]);
 t.passage=async()=>({text:turn.text,start:5});await t.peer.copy();assert.deepEqual(t.copied,['재시도 본문']);
 t.peer.clear();t.ui.checked=t.ids();a.turns.clear();a.rows.length=0;t.peer.check();
 assert.deepEqual(t.ui.checked,[]);assert.equal(t.ids().length,0);
 t.active=null;t.rooms.length=0;assert.equal(t.ids().length,0)
});
test('remote archives are opt-in even without local archives, including old hosts and late replies',async()=>{
 const t=panel(),a={...t.room,id:'a',chatRevision:1},archive={archive:true,rooms:[a]};
 t.rooms=[a];t.ui.searchIndex={groups:[archive]};t.ui.project=-1;
 assert.equal(t.peer.rows(null,'재시도').sources.length,0);
 await t.peer.run('mac');assert.equal(t.calls.length,0);
 t.rooms.push(t.room);t.ui.project=0;
 const row={...hit,session:'a'},pages=[{hits:[hit],next:{session:'r',skip:1}},{hits:[row],next:null}];
 t.reply=async q=>{assert.equal(q.archived,true);assert.equal(q.archiveOnly,true);return pages.shift()};
 assert.equal(t.peer.rows(archive,'재시도').sources.length,1);assert.equal(t.calls.length,0);
 await t.peer.run('mac');
 assert.equal(t.calls.length,2);const results=t.peer.rows(archive,'재시도').found;
 assert.equal(results.length,1);
 t.ui.checked=[results[0].match(/data-hit="(@\d+)"/)[1]];
 a.chatRevision=-2;t.peer.check();assert.deepEqual(t.ui.checked,[]);
 a.chatRevision=3;t.peer.clear();let done;
 t.reply=()=>new Promise(resolve=>{done=resolve});
 const more=t.peer.run('mac');
 t.ui.project=-1;t.peer.clear();done({hits:[row],next:null});await more;
 assert.equal(t.ids().length,0);
 t.reply=async q=>{assert.equal(q.archived,undefined);return {hits:[hit,row],next:null}};
 await t.peer.run('mac');assert.equal(t.ids().length,1)
});
test('typing away and back drops the old answer and allows a new request',async()=>{
 const t=panel();let open;
 t.peer.typed('재시도');t.reply=()=>new Promise(r=>{open=r});
 const run=t.peer.run('mac');
 t.ui.filter='재';t.peer.typed('재');t.ui.filter='재시도';t.peer.typed('재시도');
 open({hits:[hit],next:null});await run;
 assert.equal(t.ids().length,0);
 t.reply=async()=>({hits:[hit],next:null});
 await t.peer.run('mac');
 assert.equal(t.ids().length,1);assert.equal(t.calls.length,2)
});
