'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{randomUUID:id}=require('node:crypto');
const ctx=vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,'bot-data.js'),'utf8'),ctx);
const order=['antigravity','claude','codex'];
const init=s=>ctx.botIdentities(s,id),bind=(s,ids={},known=[])=>ctx.bindBotRooms(s,ids,known,order,id);
const catalog=s=>structuredClone(ctx.botCatalog(s,order,p=>p+'-default'));
test('pinned bots resolve only the visible home on the right computer, even after reordering',()=>{
 const values=new Map(),store={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
 const a={shareId:'same'},b={shareId:'next'};
 const room={bot:true,home:true,peer:'other',scope:'b:same',id:'volatile',name:'private'};
 const pinned=ctx.botShortcuts(store,'device');
 assert.equal(pinned.list([a,b],[room]).length,0);
 pinned.toggle('','b:same');pinned.toggle('other','b:same');
 assert.doesNotMatch(values.get('device'),/private|volatile/);
 const read=ctx.botShortcuts(store,'device');
 assert.deepEqual([...read.list([a,b],[room])],[0,room]);
 assert.deepEqual([...read.list([b,a],[{...room,peer:'different'},{...room,home:false}])],[1]);
 assert.deepEqual([...read.list([b],[])],[]);
 read.toggle('other','b:same');
 assert.equal(read.has('other','b:same'),false);
 assert.equal(read.has('','b:same'),true)
});
function saved(){
 return {botProfiles:[{name:'A',icon:'ShieldCheck',shareId:id(),prompt:'A rules',model:2,projects:[0],memory:'old memory',mcp:'legacy',skills:'unassigned'},
  {name:'B',prompt:'B rules',model:1,projects:[1,0],host:2}],
  routines:[{bot:0,name:'Template',time:'18:10',enabled:true},{bot:-1,name:'Not linked',enabled:false}],
  botThreads:[{home:true,name:'Home',messages:[{text:'old local example',time:'08:01'}],draft:'unsent draft',bot:0},
   {name:'Old chat',bot:0,messages:[{text:'legacy question',me:true}]},{name:'Result',bot:0,routine:0,messages:[{text:'example result'}]}]}
}
test('only a bot home can grant device tools and a bounded worker limit',()=>{
 const s=saved();init(s);bind(s);
 const p=s.botProfiles[0],scope='b:'+p.shareId;
 const home=()=>catalog(s).find(x=>x.scope===scope&&x.home);
 assert.equal(home().deviceTools,true);assert.equal(home().workerLimit,0);
 assert.ok(!Object.hasOwn(p,'deviceTools'));
 p.deviceTools=false;
 assert.equal(home().deviceTools,false);
 for(const invalid of [1,null,'true',{}]){
  p.deviceTools=invalid;assert.equal(home().deviceTools,false)
 }
 assert.equal(catalog(s).find(x=>x.home&&x.scope!==scope).deviceTools,true);
 p.deviceTools=true;p.workerLimit=3;
 assert.equal(home().deviceTools,true);assert.equal(home().workerLimit,3);
 s.botThreads.push({botId:p.shareId,bot:0,uid:id(),live:true,name:'Run',workerLimit:5,deviceTools:true});
 const topic=catalog(s).find(x=>x.scope===scope&&x.name==='Run');
 assert.ok(topic&&!('workerLimit' in topic)&&!('deviceTools' in topic));
 p.deviceTools='true';
 for(const v of [null,'2',0,-1,1.5,6,Infinity]){
  p.workerLimit=v;
  assert.equal(home().workerLimit,0);assert.equal(home().deviceTools,false)
 }
});
test('each bot is counted once on a paired computer with multiple topics or runs',()=>{
 const rooms=[{id:'plain'},{scope:'p:one'},{scope:'b:a',home:true},{scope:'b:a',runAt:100},
  {scope:'b:a',projectHome:true},{scope:'b:b'}];
 assert.deepEqual(structuredClone(ctx.botRoomCounts(rooms)),{bots:2,conversations:2})
});
test('upgrade adds identities once, restores a missing home, never arms an old timer',()=>{
 const s=saved(),before=structuredClone(s);
 init(s);bind(s);
 assert.equal(s.botProfiles.length,2);
 assert.equal(s.botThreads.length,4);
 for(const list of ['botProfiles','botThreads','routines'])for(const [i,row] of before[list].entries()){
  for(const [key,value] of Object.entries(row))assert.deepEqual(s[list][i][key],value)
 }
 assert.equal(s.botThreads.filter(t=>t.home).length,2);
 assert.equal(s.routines[0].scheduleState,'draft');
 assert.ok(s.routines[0].enabled&&!s.routines[0].instruction&&!s.routines[1].botId);
 const first=JSON.stringify(s);
 init(s);assert.equal(bind(s),false);
 assert.equal(JSON.stringify(s),first);
 const keys=[...s.botProfiles.map(p=>p.shareId),...s.routines.map(r=>r.uid),...s.botThreads.map(t=>t.uid),s.botThreads[2].runId];
 assert.equal(new Set(keys.filter(Boolean)).size,keys.length);
 s.botProfiles.reverse();s.routines.reverse();init(s);
 assert.equal(s.routines[1].bot,1);assert.equal(s.botThreads[2].bot,1);assert.equal(s.botThreads[2].routine,1);
 assert.equal(s.botThreads[2].runId,keys.at(-1))
});
test('a per-topic effort is independent of its siblings, provider and profile',()=>{
 const s=saved();init(s);bind(s);
 const p=s.botProfiles[0],topic=s.botThreads.find(t=>t.bot===0&&t.home);
 p.agentModel='m1';p.effort='medium';
 topic.picks={codex:{agentModel:'m2',effort:'high'}};
 s.botThreads.push({...topic,uid:id(),home:false,live:true,roomId:null,picks:undefined});
 const list=catalog(s);
 assert.deepEqual(list.filter(v=>v.scope==='b:'+p.shareId).map(v=>[v.model,v.effort]),[['m2','high'],['m1','medium']]);
 delete topic.picks.codex.effort;
 assert.equal(catalog(s)[0].effort,undefined);
 p.model=1;p.agentModel='opus';p.effort='max';
 assert.equal(catalog(s)[0].model,'opus');
 assert.equal(catalog(s)[0].effort,'max');
 topic.legacyProvider='codex';
 assert.equal(catalog(s)[0].model,'codex-default');
 assert.equal(catalog(s)[0].effort,undefined)
});
test('old published IDs survive upgrade; an earlier provider keeps a separate topic',()=>{
 const s=saved();init(s);
 const share=s.botProfiles[0].shareId,key='bot/'+share+'/',current=id(),prior=id();
 const ids={[key+'codex']:current,[key+'claude']:prior};
 bind(s,ids);assert.equal(bind(s,ids),false);
 const a=catalog(s).filter(v=>v.scope==='b:'+share);
 assert.equal(a.length,2);assert.equal(a[0].id,current);
 assert.equal(a[1].id,prior);assert.equal(a[1].provider,'claude');
 s.botProfiles[0].model=0;
 assert.equal(catalog(s)[0].id,current);assert.equal(catalog(s)[0].provider,'antigravity');
 const recovered=saved();init(recovered);
 bind(recovered,{},[{id:current,scope:'b:'+recovered.botProfiles[0].shareId,provider:'codex'}]);
 assert.equal(catalog(recovered)[0].id,current)
});
test('local transcripts, routine titles, disabled notes and mock grants never enter the catalog',()=>{
 const s=saved();init(s);bind(s);
 let rooms=catalog(s);
 assert.equal(rooms.length,2);assert.equal(rooms[0].instruction,'A rules');
 assert.equal(rooms[0].botProject,undefined);
 assert.equal(rooms[1].blocked,true);
 assert.doesNotMatch(JSON.stringify(rooms),/example|legacy|unassigned|unsent|memory|Template|Result|Old chat/);
 s.botProfiles[0].useMemory=true;
 const link={id:id(),root:id(),name:'Sample'};
 s.botProfiles[0].projectLinks=[link];
 const t={uid:id(),bot:0,botId:s.botProfiles[0].shareId,name:'Work',projectLink:link,live:true};
 s.botThreads.push(t);
 rooms=catalog(s);assert.match(rooms.at(-1).instruction,/old memory/);
 assert.equal(rooms.at(-1).projectScope,'p:'+link.id);assert.equal(rooms.at(-1).botProject,link.root);
 s.botProfiles[0].projectLinks=[{...link,root:id()}];
 assert.equal(catalog(s).at(-1).blocked,true);
 assert.equal(catalog(s).at(-1).botProject,link.root);
 assert.equal(catalog(s)[0].blocked,false)
});
