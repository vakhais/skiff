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
 const call=async a=>{sent.push(plain(a));if(a.action==='policy')return {rules};return view};
 return {c,sent,toasts,ui,html:()=>html,show:local=>c.applyDialog.show({title:'T',call,...(local&&{project:'p'})}),
  press:(name,as)=>nodes.find(n=>n.dataset.apply===name&&(!as||n.dataset.as===as)).onclick()}
}
const apply=more=>({id:'w1',kind:'work',state:'ready',policy:'approval',key:'k1',held:false,block:'approval',reason:'반영하려면 승인이 필요합니다.',
 instructions:[],targets:[{target:'main',files:2,code:0,status:'passed'}],...more});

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
 // A paired computer gets no scope, and an old result has none yet.
 const paired=setup({work:null,applies:[held([{target:'main',code:null,status:'script'}])]});
 await paired.show(false);
 assert.doesNotMatch(paired.html(),/실행 허용/);assert.match(paired.html(),/다시 확인/)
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
test('the empty state names the folder the next change goes to',()=>{
 const {places}=setup({}).c;
 for(const [p,plan,want] of [[{location:'auto',kind:'folder',git:true},false,/독립/],[{location:'auto',kind:'own'},false,/독립/],[{location:'separate',kind:'folder'},false,/독립/],
  [{location:'current',kind:'folder',git:true},false,/프로젝트 폴더에서/],[{location:'auto',kind:'folder',git:true,kept:true},false,/프로젝트 폴더에서/],[{location:'auto',kind:'folder',git:true},true,/계획/],[null,false,/프로젝트 폴더에서/]])
  assert.match(places.intro(p,plan),want)
});
