'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));

function setup(view,rules=[]){
 const sent=[],toasts=[],ui={},fields={};
 let html='',nodes=[];
 const dialog={contains:()=>false,querySelector:()=>null,querySelectorAll:()=>nodes};
 const c=vm.createContext({dialog,ui,document:{activeElement:null},toast:t=>toasts.push(t),setTimeout:()=>0,ic:()=>'',
  esc:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),each:(l,f)=>l.map(f).join(''),
  $:q=>fields[q],
  modal:(name,title,body)=>{
   ui.modal=name;html=body;
   nodes=[...body.matchAll(/<button[^>]*data-apply="[^>]*>/g)].map(([tag])=>({dataset:Object.fromEntries([...tag.matchAll(/data-(\w+)="([^"]*)"/g)].map(m=>[m[1],m[2]]))}))
  }});
 vm.runInContext(read('places.js')+read('applies.js')+';this.applyDialog=applyDialog;this.places=places',c);
 const call=async a=>{sent.push(plain(a));if(a.action==='policy')return {rules:typeof rules==='function'?rules():rules};return typeof view==='function'?view(a):view};
 return {c,call,sent,toasts,ui,html:()=>html,show:(local,more)=>c.applyDialog.show({title:'T',call,...(local&&{project:'p'}),...more}),
  nth:(name,n)=>nodes.filter(x=>x.dataset.apply===name)[n],
  press:(name,as)=>nodes.find(n=>n.dataset.apply===name&&(!as||n.dataset.as===as)).onclick()}
}
const apply=more=>({id:'w1',kind:'work',state:'ready',policy:'approval',key:'k1',held:false,block:'approval',reason:'반영하려면 승인이 필요합니다.',
 instructions:[],targets:[{target:'main',files:2,code:0,status:'passed'}],...more});

test('both computers distinguish a main review from a command check',async()=>{
 for(const local of [true,false]){
  const t=setup({work:null,applies:[apply({state:'applied',policy:'auto',block:null,reason:null,targets:[{files:2,status:'reviewed'}]})]});
  await t.show(local);
  assert.match(t.html(),/메인 검증 통과/);
  assert.doesNotMatch(t.html(),/검사 미통과|검사 없음|종료 코드/)
 }
});
test('an approval names the result on screen',async()=>{
 const t=setup({work:null,applies:[apply()]});
 await t.show(true);
 assert.match(t.html(),/main/);assert.match(t.html(),/검사 통과/);assert.match(t.html(),/반영 방식/);
 await t.press('approve');
 assert.deepEqual(t.sent.find(a=>a.action==='approve'),{action:'approve',id:'w1',key:'k1'})
});
test('a changed check is let run by its exact scope, apart from approving the result',async()=>{
 const held=targets=>apply({state:'held',block:'script',reason:'검사 파일이 바뀌었습니다.',targets});
 const t=setup({work:null,applies:[held([{target:'main',code:null,status:'script',command:'node verify.cjs',edited:['verify.cjs'],scope:'s1'}])]});
 await t.show(true);
 assert.match(t.html(),/검사 실행 전/);assert.match(t.html(),/node verify\.cjs/);assert.match(t.html(),/바뀐 검사 파일 · verify\.cjs/);
 assert.doesNotMatch(t.html(),/승인하고 반영|다시 검사/);
 await t.press('accept');
 assert.deepEqual(t.sent.find(a=>a.action==='accept'),{action:'accept',id:'w1',scope:'s1'});
 // The window runs it with the next attempt of its team. Until then it says so.
 const given=setup({work:null,applies:[held([{target:'main',code:null,status:'script',command:'node verify.cjs',edited:['verify.cjs'],scope:'s1',granted:true}])]});
 await given.show(true);
 assert.match(given.html(),/검사 실행 허용됨/);assert.doesNotMatch(given.html(),/바뀐 검사 실행 허용|검사 실행 전/);
 // A paired computer gets no scope, and an old result has none yet.
 const paired=setup({work:null,applies:[held([{target:'main',code:null,status:'script'}])]});
 await paired.show(false);
 assert.doesNotMatch(paired.html(),/실행 허용/);assert.match(paired.html(),/다시 확인/)
});
test('a hook that work changed and a commit that a hook changed are looked at and answered by their exact scope',async()=>{
 const held=(block,t)=>setup({work:null,applies:[apply({kind:'team',state:'held',block,reason:'이유',targets:[{target:'main',code:null,status:block,project:'p1',scope:'s1',granted:false,...t}]})]});
 const buttons=t=>[...t.html().matchAll(/<button[^>]*data-apply="(\w+)"[^>]*>([^<]*)</g)].map(m=>m[1]+' '+m[2]);
 const opened=async(t,n=0)=>{
  const seen=[];Object.assign(t.c,{closeModal:()=>seen.push('closed'),gitView:{between:(id,range,title)=>seen.push([id,range.from,range.to,title])}});
  await t.nth('compare',n).onclick();return seen
 };
 const hooks={hooks:['.githooks/pre-commit','<lint>.sh'],from:'base',to:'tree'};
 const t=held('hooks',hooks);
 await t.show(true);
 assert.match(t.html(),/훅 실행 전/);assert.match(t.html(),/바뀐 훅 파일 · \.githooks\/pre-commit, &lt;lint>\.sh/);
 assert.deepEqual(buttons(t),['hold 반영 보류','resume 다시 확인','compare 변경 보기','accept 바뀐 훅 실행 허용','policy 저장·검사 실행 허용']);
 // It takes a press of its own: nothing leads there by itself.
 assert.doesNotMatch(t.html(),/autofocus|primary act/);
 const before=t.sent.length;
 assert.deepEqual(await opened(t),['closed',['p1','base','tree','바뀐 훅']]);assert.equal(t.sent.length,before);
 await t.press('accept');
 assert.deepEqual(t.sent.find(a=>a.action==='accept'),{action:'accept',id:'w1',scope:'s1'});
 const given=held('hooks',{...hooks,granted:true});
 await given.show(true);
 assert.match(given.html(),/훅 실행 허용됨/);assert.doesNotMatch(given.html(),/바뀐 훅 실행 허용/);
 // A commit the hook changed, one it left something beside, and both.
 const commit='c0ffee0011223344';
 for(const [more,labels,shown,line] of [
  [{from:'tree',rest:null},['compare 변경 보기'],[['p1','tree',commit,'훅이 바꾼 내용']],false],
  [{from:null,rest:'left'},['compare 변경 보기'],[['p1',commit,'left','커밋에 없는 변경']],false],
  [{from:'tree',rest:'left'},['compare 변경 보기','compare 남은 변경 보기'],[['p1','tree',commit,'훅이 바꾼 내용'],['p1',commit,'left','커밋에 없는 변경']],true]
 ]){
  const a=held('altered',{commit,...more});
  await a.show(true);
  assert.match(a.html(),/훅 실행 후 · c0ffee00/);assert.equal(/커밋에 없는 변경이 작업 폴더에 남아/.test(a.html()),line);
  assert.deepEqual(buttons(a).slice(2,-1),[...labels,'accept 이대로 진행']);
  for(const [n,want] of shown.entries())assert.deepEqual((await opened(a,n))[1],want);
  await a.press('accept');
  assert.deepEqual(a.sent.find(a=>a.action==='accept'),{action:'accept',id:'w1',scope:'s1'})
 }
 // A paired computer hears how many there are and decides nothing.
 for(const [block,more] of [['hooks',{hooks:2}],['altered',{}]]){
  const away=held(block,{scope:null,project:null,granted:undefined,...more});
  await away.show(false);
  assert.deepEqual(buttons(away),['hold 반영 보류','resume 다시 확인']);
  assert.equal(/바뀐 훅 파일 2개/.test(away.html()),block==='hooks')
 }
});
test('a stopped team says so and offers nothing that would move it',async()=>{
 const t=setup({work:null,applies:[apply({kind:'team',state:'held',block:'stopped',reason:'작업 중단'})]});
 await t.show(false);
 assert.match(t.html(),/작업 중단/);assert.match(t.html(),/반영 보류/);assert.doesNotMatch(t.html(),/승인하고 반영|다시 확인|다시 검사/)
});
test('both ends see only the pending correction and send the order they saw',async()=>{
 const buttons=t=>[...t.html().matchAll(/<button[^>]*data-apply="(\w+)"[^>]*>([^<]*)</g)].map(m=>m[1]+' '+m[2]);
 const edit={id:'later',goal:1,queued:true,class:'hold',ask:false,text:'기한 <수정>'};
 const current=()=>({work:{ready:true},applies:[apply({kind:'team',state:'held',block:'instructions',instructions:[
  {id:'earlier',goal:1,text:'자동으로 이어갈 항목',class:'next',automatic:true,queued:true},edit
 ]})]});
 for(const local of [true,false]){
  const t=setup(current);
  await t.show(local,{order:true});
  assert.match(t.html(),/기한 &lt;수정>/);
  assert.doesNotMatch(t.html(),/자동으로 이어갈 항목|검사 명령|반영 방식|이 작업|승인하고 반영/);
  assert.deepEqual(buttons(t),['classify 현재 작업 먼저 반영','classify 반영 보류']);
  await t.press('classify','next');
  assert.deepEqual(t.sent.find(a=>a.action==='classify'),{action:'classify',id:'w1',request:'later',goal:1,as:'next',previous:'hold'});
  assert.ok(!t.sent.some(a=>a.action==='policy'))
 }
 const restricted=setup({...current(),canDecide:false});
 await restricted.show(false,{order:true});
 assert.deepEqual(buttons(restricted),[]);
 assert.match(restricted.html(),/실행 컴퓨터에서 선택/)
});
test('an open instruction is answered by itself and nothing can be approved over it',async()=>{
 const t=setup({work:null,applies:[apply({state:'held',block:'instructions',reason:'확인하지 않은 지시 1개',
  instructions:[{id:'r1',goal:2,text:'병합하지 <마>',class:null,included:false},{id:'r2',goal:1,text:'포함됨',class:null,included:true},{hidden:true,class:null,included:false}]})]});
 await t.show(false);
 assert.match(t.html(),/병합하지 &lt;마>/);assert.doesNotMatch(t.html(),/포함됨|승인하고 반영|반영 방식/);assert.match(t.html(),/실행 컴퓨터에서 확인할 지시/);
 await t.press('classify','hold');
 assert.deepEqual(t.sent.find(a=>a.action==='classify'),{action:'classify',id:'w1',request:'r1',goal:2,as:'hold'});
 assert.ok(!t.sent.some(a=>a.action==='policy'),'a paired computer does not ask for rules')
});
test('the request a result was made for needs no answer unless the host asks',async()=>{
 const said=(id,more)=>({id,goal:1,text:id+' 내용',class:null,included:true,...more});
 const t=setup({work:null,applies:[apply({state:'held',policy:'auto',block:'instructions',reason:'x',
  instructions:[said('first',{ask:false}),said('second',{ask:true}),said('plan',{included:false,before:true,class:'next',ask:false})]})]});
 await t.show(true);
 assert.doesNotMatch(t.html(),/first 내용/);assert.match(t.html(),/second 내용/);assert.match(t.html(),/plan 내용/)
});
test('a next task that is in the result already says so beside it, with what can be done',async()=>{
 const said={id:'r1',goal:2,text:'나중에 할 일',class:'next',included:true};
 const where={target:'main',files:2,code:0,status:'passed',project:'p1',base:'b0',commit:'c0'};
 const on=(more,i={},target=where)=>setup({work:null,applies:[apply({state:'held',policy:'auto',block:'instructions',reason:'확인하지 않은 지시 1개',instructions:[{...said,...i}],targets:[target],...more})]});
 const buttons=t=>[...t.html().matchAll(/<button[^>]*data-apply="(\w+)"[^>]*>([^<]*)</g)].map(m=>m[1]+' '+m[2]).filter(b=>!b.startsWith('policy'));
 const t=on({},{ask:true});
 await t.show(true);
 assert.match(t.html(),/이미 이번 결과에 포함돼 있습니다\. 그래서 반영을 보류했습니다/);
 assert.doesNotMatch(t.html(),/확인하지 않은 지시/);
 assert.deepEqual(buttons(t),['inside 변경 보기','classify 이번에 포함','hold 반영 보류','resume 다시 확인']);
 // Looking asks the host for nothing.
 const seen=[],before=t.sent.length;
 Object.assign(t.c,{closeModal:()=>seen.push('closed'),gitView:{between:(id,range)=>seen.push([id,range.from,range.to])}});
 await t.press('inside');
 assert.deepEqual([seen,t.sent.length],[['closed',['p1','b0','c0']],before]);
 await t.press('classify');
 assert.deepEqual(t.sent.find(a=>a.action==='classify'),{action:'classify',id:'w1',request:'r1',goal:2,as:'goal'});
 await t.press('hold');
 assert.deepEqual(t.sent.find(a=>a.action==='hold'),{action:'hold',id:'w1'});
 // Under approval it holds nothing up, and is not said to.
 const asked=on({state:'ready',policy:'approval',block:'approval'},{ask:false});
 await asked.show(true);
 assert.match(asked.html(),/반영하면 함께 적용됩니다/);assert.doesNotMatch(asked.html(),/반영을 보류했습니다/);
 const held=on({held:true,block:'hold'},{ask:true});
 await held.show(true);
 assert.match(held.html(),/반영 보류 중입니다/);assert.deepEqual(buttons(held),['inside 변경 보기','classify 이번에 포함','release 보류 해제']);
 // A paired computer has no files to show.
 const away=on({},{ask:true},{target:'main',files:2,code:0,status:'passed'});
 await away.show(false);
 assert.deepEqual(buttons(away),['classify 이번에 포함','hold 반영 보류','resume 다시 확인']);
 // One that is not in the result keeps the three choices.
 const apart=on({},{included:false,ask:false});
 await apart.show(true);
 assert.doesNotMatch(apart.html(),/이미 이번 결과에/);
 assert.deepEqual(buttons(apart),['classify 이 작업','classify 다음 작업','classify 반영 금지','hold 반영 보류','resume 다시 확인'])
});
test('a missing check command is offered to be set and starts nothing',async()=>{
 const t=setup({work:{id:'w1',ready:true,target:'main',policy:'auto',setup:true},applies:[]});
 await t.show(true);
 assert.match(t.html(),/검사 명령 필요/);assert.doesNotMatch(t.html(),/<details class="group" open/);
 const before=t.sent.length;
 await t.press('setup');
 assert.match(t.html(),/<details class="group" open/);assert.equal(t.sent.length,before);
 const held=setup({work:null,applies:[apply({state:'held',policy:'auto',block:'check',setup:true})]});
 await held.show(true);
 assert.match(held.html(),/검사 명령 설정/);assert.doesNotMatch(held.html(),/다시 검사/);
 const paired=setup({work:null,applies:[apply({state:'held',policy:'auto',block:'check',setup:true})]});
 await paired.show(false);
 assert.doesNotMatch(paired.html(),/검사 명령 설정|다시 검사/)
});
test('a project without a choice opens on it, and changed check files are named',async()=>{
 const t=setup({work:{id:'w1',ready:true,target:'main',policy:'approval',unset:true},applies:[]});
 await t.show(true);
 assert.match(t.html(),/설정 안 함 · 승인 후 반영/);assert.match(t.html(),/<details class="group" open/);
 const e=setup({work:null,applies:[apply({targets:[{target:'main',code:0,status:'passed',edited:['<verify>.cjs']}]})]});
 await e.show(true);
 assert.match(e.html(),/바뀐 검사 파일 · &lt;verify>\.cjs/)
});
test('a check for several names both sides, and either can take it back',async()=>{
 const members=[{own:true,session:'a',state:'ready'},{own:false,state:'waiting'}];
 const t=setup({work:null,applies:[apply({state:'held',block:'joint',reason:'기다립니다'})],joint:{id:'j1',state:'open',members}});
 await t.show(true);
 assert.match(t.html(),/함께 검사 후 반영/);assert.match(t.html(),/다른 작업<\/span><small class="fg3">결과 대기 중/);
 await t.press('leave');
 assert.deepEqual(t.sent.find(a=>a.action==='leave'),{action:'leave',joint:'j1'});
 // Too late to take back.
 const begun=setup({work:null,applies:[apply({state:'applying'})],joint:{id:'j1',state:'applying',members}});
 await begun.show(true);
 assert.doesNotMatch(begun.html(),/조건 해제/);
 // Offered only where the host can say what there is.
 const none=setup({work:null,applies:[apply()]});
 await none.show(true);
 assert.doesNotMatch(none.html(),/함께 검사/)
});
test('a conversation that works in the folder of another is not offered to be checked with',async()=>{
 const t=setup({work:{id:'w1',ready:true,target:'main',policy:'auto'},applies:[]});
 const choices=[{request:'r1',session:'w1',state:'running',goal:1,text:'이어서',guest:true},{request:'r2',session:'w0',state:'done',goal:2,text:'먼저',guest:false},{request:'r3',session:'b',state:'waiting',goal:1,text:'다른 일'}];
 await t.show(true,{choices:async()=>({choices})});
 await t.press('pick');
 assert.doesNotMatch(t.html(),/이어서/);assert.match(t.html(),/먼저/);assert.match(t.html(),/다른 일/);
 const none=setup({work:{id:'w1',ready:true,target:'main',policy:'auto'},applies:[]});
 await none.show(true,{choices:async()=>({choices:choices.slice(0,1)})});
 await none.press('pick');
 assert.deepEqual(none.toasts,['함께 검사할 작업이 없습니다.'])
});
test('the empty state names the folder the next change goes to',()=>{
 const {places}=setup({}).c;
 for(const [p,plan,want] of [[{location:'auto',kind:'folder',git:true},false,/독립/],[{location:'auto',kind:'own'},false,/독립/],[{location:'separate',kind:'folder'},false,/독립/],
  [{location:'current',kind:'folder',git:true},false,/프로젝트 폴더에서/],[{location:'auto',kind:'folder',git:true,kept:true},false,/프로젝트 폴더에서/],[{location:'auto',kind:'folder',git:true},true,/계획/],[null,false,/프로젝트 폴더에서/]])
  assert.match(places.intro(p,plan),want)
});
test('a pick is applied by itself and is never checked together with another work',async()=>{
 const pick=more=>apply({id:'op1',kind:'pick',op:'op1',state:'held',targets:[{label:'복구 커밋',name:'api',target:'develop',files:1,code:0,status:'passed'}],...more});
 const offered=async view=>{const t=setup(view);await t.c.applyDialog.show({title:'T',choices:async()=>({choices:[]}),call:async a=>a.action==='policy'?{rules:[]}:view});return t.html()};
 const alone=await offered({work:null,applies:[pick()]});
 assert.match(alone,/복구 커밋 · api · develop/);assert.doesNotMatch(alone,/함께 검사/);
 assert.match(await offered({work:null,applies:[pick(),apply({state:'held'})]}),/다른 작업과 함께 검사/)
});
test('an answer to a team that this window goes on with starts its next attempt',async()=>{
 const script=more=>({target:'main',code:null,status:'script',scope:'s1',granted:false,...more});
 for(const [action,before,after,goes] of [
  ['approve',{},{block:null,reason:null,go:true,approved:true},true],
  // Still open, or refused by the host.
  ['approve',{},{},false],
  ['approve',{},null,false],
  ['accept',{state:'held',block:'script',targets:[script()]},{targets:[script({granted:true})],go:true},true],
  ['accept',{state:'held',block:'script',targets:[script(),script({scope:'s2'})]},{targets:[script({granted:true}),script({scope:'s2'})]},false],
  ['resume',{state:'held',block:'error',reason:'원본 폴더 변경'},{},true],
  ['resume',{state:'held',block:'error',reason:'원본 폴더 변경'},null,false],
  ['resume',{state:'applying',block:'partial',reason:'원본 폴더 변경'},{},true],
  ['resume',{state:'held',block:'running',reason:'x'},{},false],
  ['resume',{state:'held',block:'script',targets:[script()]},{},false],
  ['accept',{state:'held',block:'hooks',targets:[script({status:'hooks'})]},{targets:[script({status:'hooks',granted:true})],go:true},true],
  ['accept',{state:'held',block:'altered',targets:[script({status:'altered'})]},{targets:[script({status:'altered',granted:true})],go:true},true],
  // The host goes on with it by itself.
  ['accept',{state:'held',block:'hooks',targets:[script({status:'hooks'})]},{state:'open',targets:[script({status:'hooks',granted:true})],go:false},false],
  // Kept for a window that was closed right after the answer.
  ['resume',{state:'held',block:'hooks',go:true,targets:[script({status:'hooks',granted:true})]},{},true],
  ['resume',{state:'held',block:'hooks',targets:[script({status:'hooks'})]},{},false],
  ['resume',{state:'held',block:'altered',targets:[script({status:'altered'})]},{},false],
  ['recheck',{state:'held',block:'check',reason:'통합 테스트 미통과'},{},true],
  ['hold',{},{held:true,block:'hold'},false],
  ['classify',{state:'held',block:'instructions',instructions:[{id:'r1',goal:1,text:'x',class:null,ask:true}]},{block:null,go:true},true]
 ]){
  let row=apply({kind:'team',...before});const went=[];
  const t=setup(a=>{
   if(a.action===action){if(!after)throw Error('바뀌었습니다.');row={...row,...after}}
   return {work:null,applies:[row]}
  });
  await t.show(true,{goOn:id=>{went.push(id)}});
  await t.press(action);
  assert.deepEqual([went,t.toasts.length],[goes?['w1']:[],after?0:1],action+JSON.stringify(after));
  if(after?.approved){assert.match(t.html(),/승인됨/);assert.doesNotMatch(t.html(),/승인하고 반영|승인이 필요/)}
 }
});
test('a result is followed while the settings are open, but not while somebody is at them',async()=>{
 let state='checking';const group={open:true,addEventListener:()=>{}};
 const t=setup(()=>({work:{id:'w1',ready:true,target:'main',policy:'approval',unset:true},applies:[apply({state,block:state==='ready'?'approval':null})]}));
 let tick;t.c.setTimeout=f=>{tick=f};t.c.dialog.querySelector=q=>q==='details.group'?group:null;
 const looks=async()=>{const n=t.sent.filter(a=>a.action==='status').length;await tick();return t.sent.filter(a=>a.action==='status').length-n};
 await t.show(true);
 assert.match(t.html(),/<details class="group" open/);assert.doesNotMatch(t.html(),/승인하고 반영/);
 // Open settings alone hold nothing up. The field somebody is in would lose its caret.
 assert.equal(await looks(),1);
 t.c.document.activeElement={closest:q=>q.includes('#applyCommand')};assert.equal(await looks(),0);
 t.c.document.activeElement=null;state='ready';assert.equal(await looks(),1);
 assert.match(t.html(),/승인하고 반영/);assert.match(t.html(),/<details class="group" open/)
});
// The settings with their fields, over a host that refuses a save made from an
// older version, as apply.rs does.
const moved='다른 창에서 설정이 바뀌었습니다. 다시 열어 확인하세요.';
function desk(host){
 const at={};let tick,group,draws=0;
 const t=setup(async a=>{
  if(a.action!=='setPolicy'){const now=plain(host.view);await host.look;if(host.lost)throw 'lost';return now}
  await host.save;
  const {branch,policy,command,version}=a,old=host.rules.find(r=>r.branch===branch);
  if((old?.version||0)!==version)throw moved;
  host.rules=[...host.rules.filter(r=>r!==old),{branch,policy,command,version:version+1}];
  return {rules:plain(host.rules)}
 },()=>plain(host.rules));
 const draw=t.c.modal;
 t.c.modal=(name,title,body)=>{
  draw(name,title,body);draws++;
  const picked=id=>body.match(new RegExp('id="'+id+'">(.*?)</select>'))[1].match(/value="([^"]*)" selected/)?.[1]||'',on={};
  group={open:body.includes('<details class="group" open'),addEventListener:(name,f)=>on[name]=f,on};
  for(const [id,value] of [['applyBranch',picked('applyBranch')],['applyPolicy',picked('applyPolicy')],['applyCommand',body.match(/id="applyCommand"[^>]* value="([^"]*)"/)[1]]])at['#'+id]={value}
 };
 Object.assign(t.c,{$:q=>at[q],setTimeout:f=>{tick=f}});
 t.c.dialog.querySelector=q=>q==='details.group'?group:null;
 const looks=()=>t.sent.filter(a=>a.action==='status').length;
 return Object.assign(t,{draws:()=>draws,
  fields:()=>['#applyBranch','#applyPolicy','#applyCommand'].map(q=>at[q].value),
  enter:(q,value)=>{at[q].value=value;group.on.input({target:at[q]});at[q].onchange?.()},
  fold:open=>{group.open=open;group.on.toggle()},
  within:q=>{t.c.document.activeElement=q?{closest:all=>all.includes(q)}:null},
  // How often the dialog looked by itself.
  follow:async()=>{const n=looks();await tick();return looks()-n},
  saves:()=>t.sent.filter(a=>a.action==='setPolicy').map(a=>[a.branch,a.policy,a.command,a.version])})
}
const rule=(branch,policy,command,version=1)=>({branch,policy,command,version});
const work=more=>({id:'w1',ready:true,target:'develop',policy:'approval',...more});

test('what is entered in the settings stays until it is saved, folded away or closed, and the result is followed',async()=>{
 const checking={work:null,applies:[apply({state:'checking',block:null,reason:null})]},ready={work:null,applies:[apply()]};
 const host={view:{work:work({unset:true}),applies:[]},rules:[]},t=desk(host);
 const o={title:'T',project:'p',call:t.call},open=()=>t.c.applyDialog.entry(o).run();
 await open();
 t.enter('#applyPolicy','auto');t.enter('#applyCommand','npm test');
 host.view=checking;await t.press('prepare');
 assert.match(t.html(),/검사 중/);assert.deepEqual(t.fields(),['','auto','npm test']);
 host.view=ready;assert.equal(await t.follow(),1);
 assert.match(t.html(),/승인하고 반영/);assert.deepEqual(t.fields(),['','auto','npm test']);
 assert.deepEqual(t.saves(),[],'nothing is saved by it');
 // Each branch has its own.
 host.view={work:work(),applies:checking.applies};host.rules=[rule('develop','manual','make')];await t.press('hold');
 t.enter('#applyBranch','develop');assert.deepEqual(t.fields(),['develop','manual','make']);
 t.enter('#applyCommand','make check');
 t.enter('#applyBranch','');assert.deepEqual(t.fields(),['','auto','npm test']);
 t.enter('#applyBranch','develop');assert.deepEqual(t.fields(),['develop','manual','make check']);
 // Saved, it is what the host has. The other one still waits.
 await t.press('policy');
 assert.deepEqual([t.saves(),t.toasts],[[['develop','manual','make check',1]],['반영 방식을 저장했습니다.']]);
 host.rules=[rule('develop','approval','make all',3)];assert.equal(await t.follow(),1);
 assert.deepEqual(t.fields(),['develop','approval','make all']);
 t.enter('#applyBranch','');assert.deepEqual(t.fields(),['','auto','npm test']);
 // Folded, the fields say again what is stored.
 t.fold(false);assert.deepEqual(t.fields(),['','','']);
 t.fold(true);assert.equal(await t.follow(),1);assert.deepEqual(t.fields(),['','','']);
 // To look at another branch enters nothing for the one before.
 t.enter('#applyBranch','develop');host.rules=[rule('','auto','npm test')];await t.follow();
 t.enter('#applyBranch','');assert.deepEqual(t.fields(),['','auto','npm test']);
 t.enter('#applyCommand','npm run a');await open();
 assert.deepEqual(t.fields(),['','auto','npm test'])
});
test('a branch that was chosen stays the chosen one while its work is being checked',async()=>{
 // Nothing names the branch until the check has got to it.
 const host={view:{work:work(),applies:[]},rules:[]},t=desk(host);
 await t.show(true);
 t.enter('#applyBranch','develop');t.enter('#applyPolicy','auto');t.enter('#applyCommand','npm test');
 host.view={work:null,applies:[apply({state:'checking',targets:[],block:null,reason:null})]};await t.press('prepare');
 assert.deepEqual(t.fields(),['develop','auto','npm test']);
 // The other one, and back to what was entered.
 t.enter('#applyBranch','');assert.deepEqual(t.fields(),['','','']);
 assert.match(t.html(),/<option value="develop">develop</);
 t.enter('#applyBranch','develop');await t.press('policy');
 assert.deepEqual(t.saves(),[['develop','auto','npm test',0]])
});
test('a choice among other works does not cost what is entered',async()=>{
 const host={view:{work:work(),applies:[apply({state:'checking',block:null,reason:null})]},rules:[]},t=desk(host);
 await t.show(true,{choices:async()=>({choices:[{session:'b',request:'r1',goal:1,state:'waiting'}]})});
 t.enter('#applyPolicy','auto');t.enter('#applyCommand','npm test');
 // One look is on its way when the choice opens. It would close it.
 let go;host.look=new Promise(r=>go=r);host.view={work:work(),applies:[apply()]};host.rules=[rule('','manual','make')];
 const looked=t.follow();
 await t.press('pick');go();await looked;
 assert.match(t.html(),/함께 검사할 작업/);assert.match(t.html(),/검사 중/);assert.deepEqual(t.fields(),['','auto','npm test']);
 assert.equal(await t.follow(),0);
 await t.press('policy');
 assert.deepEqual([t.saves(),t.toasts],[[['','auto','npm test',0]],[moved]])
});
test('another window that changed the settings is not overwritten unnoticed',async()=>{
 const checking={work:null,applies:[apply({state:'checking',block:null,reason:null})]};
 const other=()=>[rule('','approval','npm run check',2)];
 const open=async()=>{const host={view:checking,rules:[rule('','approval','npm test')]},t=desk(host);await t.show(true);return {host,t}};
 // Nothing entered: the fields say what is stored now.
 {
  const {host,t}=await open();
  host.rules=other();assert.equal(await t.follow(),1);
  assert.deepEqual(t.fields(),['','approval','npm run check']);
  t.enter('#applyPolicy','auto');await t.press('policy');
  assert.deepEqual(host.rules,[rule('','auto','npm run check',3)])
 }
 // Entered over the old ones, before or while the dialog looks.
 for(const during of [false,true]){
  const {host,t}=await open();
  const entered=()=>{t.within('#applyPolicy');t.enter('#applyPolicy','auto')};
  if(!during){entered();t.within(null)}
  host.rules=other();let go;host.look=new Promise(r=>go=r);
  const looked=t.follow();
  if(during)entered();
  go();await looked;t.within(null);
  for(let i=0;i<2;i++){
   await t.press('policy');
   assert.deepEqual([t.saves()[i],t.toasts[i],host.rules],[['','auto','npm test',1],moved,other()]);
   assert.deepEqual(t.fields(),['','auto','npm test'],'a refused save loses nothing')
  }
  assert.equal(await t.follow(),1,'and stops nothing');
  // Opened again it shows them.
  await t.show(true);assert.deepEqual(t.fields(),['','approval','npm run check']);
  t.enter('#applyPolicy','auto');await t.press('policy');
  assert.deepEqual(host.rules,[rule('','auto','npm run check',3)])
 }
});
test('nothing is drawn while the settings are saved, and what is typed meanwhile can be saved next',async()=>{
 const host={view:{work:null,applies:[apply({state:'checking',block:null,reason:null})]},rules:[rule('','approval','npm test')]},t=desk(host);
 await t.show(true);
 host.view={work:null,applies:[apply()]};
 let seen,saved;host.look=new Promise(r=>seen=r);const looked=t.follow();
 t.enter('#applyCommand','npm run a');
 host.save=new Promise(r=>saved=r);const first=t.press('policy'),drawn=t.draws();
 seen();await looked;
 assert.deepEqual([await t.follow(),t.draws()],[0,drawn]);
 t.enter('#applyCommand','npm run b');
 saved();await first;
 assert.match(t.html(),/승인하고 반영/);assert.deepEqual(t.fields(),['','approval','npm run b']);
 await t.press('policy');
 assert.deepEqual([host.rules,t.toasts],[[rule('','approval','npm run b',3)],['반영 방식을 저장했습니다.','반영 방식을 저장했습니다.']])
});
test('a look that an answer has overtaken is not drawn',async()=>{
 const host={view:{work:null,applies:[apply({state:'checking',block:null,reason:null})]},rules:[]},t=desk(host);
 await t.show(true);
 let go;host.look=new Promise(r=>go=r);host.view={work:null,applies:[apply()]};const looked=t.follow();
 host.look=null;host.view={work:null,applies:[apply({state:'held',held:true,block:'hold',reason:null})]};
 await t.press('hold');assert.match(t.html(),/보류 해제/);
 go();await looked;
 assert.match(t.html(),/보류 해제/)
});
test('the last look after an attempt is taken once nothing is in its way',async()=>{
 const team=more=>({work:null,applies:[apply({kind:'team',block:null,reason:null,...more})]});
 // Before the look, or while it is taken.
 for(const late of [false,true])for(const [name,way] of [['a field',(t,host,on)=>t.within(on?'#applyCommand':null)],['no answer',(t,host,on)=>{host.lost=on}]]){
  const host={view:team({go:true,approved:true}),rules:[]},t=desk(host);let end,go;
  await t.show(true,{goOn:()=>new Promise(r=>end=r)});
  await t.press('resume');
  end();await new Promise(r=>setTimeout(r));host.view=team({state:'applied'});
  if(late)host.look=new Promise(r=>go=r);
  const looked=late&&t.follow();
  way(t,host,true);
  if(late){go();await looked}else await t.follow();
  assert.match(t.html(),/승인됨/,name);
  way(t,host,false);
  assert.deepEqual([await t.follow(),await t.follow()],[1,0],name);assert.match(t.html(),/반영됨/,name)
 }
});
test('an attempt that an answer started is followed to its end',async()=>{
 const t=setup({work:null,applies:[apply({kind:'team',state:'ready',go:true,approved:true,block:null,reason:null})]});
 let tick,end;t.c.setTimeout=f=>{tick=f};
 const looks=async()=>{const n=t.sent.filter(a=>a.action==='status').length;await tick();return t.sent.filter(a=>a.action==='status').length-n};
 await t.show(true,{goOn:()=>new Promise(r=>end=r)});
 assert.equal(await looks(),0);
 await t.press('resume');
 assert.deepEqual([await looks(),await looks()],[1,1]);
 end();await new Promise(r=>setTimeout(r));
 assert.deepEqual([await looks(),await looks()],[1,0],'once more after it is over')
});
test('only a team that can go on and was not stopped by the user is asked for here',async()=>{
 const t=setup({}),went=[];let can=true;
 Object.assign(t.c,{canResumeTeam:()=>can,resumeTeam:async s=>went.push(s.name),needLinks:{},hostQueue:{},localHost:()=>({})});
 const team=(...ids)=>t.c.applyDialog.local({name:ids.join(),team:{batches:ids.map(id=>({id,...(id==='h'&&{finale:'f'})}))}});
 assert.ok(team('a','b').goOn('a') instanceof Promise);
 const stopped=t.c.applyDialog.local({name:'stopped',team:{cancelled:true,batches:[{id:'a'},{id:'b'}]}});
 for(const o of [team('a','b'),team('a')])assert.equal(o.goOn('c'),undefined);
 // The host goes on with this one.
 team('h').goOn('h');
 team('d').goOn('d');stopped.goOn('a');t.c.applyDialog.local({name:'none'}).goOn('a');
 can=false;team('a','c').goOn('a');
 assert.deepEqual(went,['a,b','d'])
});
