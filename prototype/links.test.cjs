'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');

function page(){
 const seen={modal:null,toasts:[],closed:0,form:null,values:{}};
 const env=vm.createContext({esc,console,seen,each:(l,f)=>l.map(f).join(''),state:{sessions:[{uid:'a'},{uid:'b'}]},sessionTitle:i=>['가입','<로그인>'][i],
  btn:(go,html,cls='',title='')=>`<button data-go="${go}" class="${cls}" title="${title}">${html}</button>`,ib:(go,icon,title)=>`<button data-go="${go}" title="${title}"></button>`,
  toast:t=>seen.toasts.push(t),closeModal:()=>{seen.closed++},
  modal:(name,title,body)=>{seen.modal={name,body};seen.form={querySelectorAll:()=>[...body.matchAll(/data-need="(\d+)"/g)].map(m=>({dataset:{need:m[1]},value:seen.values[m[1]]||''}))}},
  $:()=>seen.form});
 return {seen,links:vm.runInContext(read('links.js')+';needLinks',env)}
}
const submit=seen=>seen.form.onsubmit({preventDefault(){},stopPropagation(){}});
const choices=[{request:'r1',session:'a',state:'running',goal:2,text:'<b>'},{request:'r2',session:'b',state:'done',goal:1,text:null}];

test('a queued row names what it waits for, and what needs the user comes first',()=>{
 const {links}=page(),needs=[{session:'a',state:'ready',request:'r1'},{session:'b',state:'waiting',request:'r2'}];
 assert.match(links.row({host:true,needs},0,''),/data-go="links:0".*‘&lt;로그인>’ 결과 대기 중 외 1건/);
 assert.match(links.row({host:true,needs:[...needs,{state:'held'}]},1,'peer:q:'),/peer:q:links:1.*gold.*‘앞선 작업’ 연결 확인 필요/);
 // Nothing to change before the host has it, or while it starts.
 assert.equal(links.row({needs},0,''),'');
 assert.equal(links.row({host:true,sending:true},0,''),'');
});
test('the choice is sent with the goal that was shown and nothing of the text',async()=>{
 const {links,seen}=page();
 let done=0;
 await links.item('s',async()=>({choices}),links.local,()=>done++).run();
 assert.ok(!seen.modal.body.includes('<b>'));
 seen.values={1:'candidate'};
 await submit(seen);
 assert.deepEqual([seen.closed,done],[1,1]);
 assert.match(links.item('s').description,/로그인/);
 const taken=links.take('s');
 assert.equal(JSON.stringify(links.sent(taken)),'[{"request":"r2","stage":"candidate","goal":1}]');
 // One message only, and it comes back when that was not stored.
 assert.equal(links.take('s'),null);
 links.back('s',taken);
 assert.equal(links.of('s').length,1);
});
test('a lost link is shown, and a refused change keeps the dialog open',async()=>{
 const {links,seen}=page();
 await links.pick({load:async()=>({choices}),now:[{state:'held',session:null},{request:'r1',stage:'applied',session:'a',state:'waiting'}],apply:async()=>false});
 assert.match(seen.modal.body,/저장하면 연결이 해제됩니다/);
 assert.match(seen.modal.body,/value="applied" selected/);
 await submit(seen);
 assert.equal(seen.closed,0);
 await links.pick({load:async()=>{throw '연결을 지원하지 않습니다.'},apply(){}});
 assert.deepEqual(seen.toasts,['연결을 지원하지 않습니다.']);
});
const json=v=>JSON.parse(JSON.stringify(v));
const load=async()=>({choices});
test('a message that names exactly one task and its end is linked to it',async()=>{
 const {links}=page();
 for(const [text,stage] of [['가입 작업 반영 후에 화면을 고쳐 줘','applied'],['‘가입’ 작업이 완료된 뒤 화면을 고쳐 줘','result'],['화면을 고쳐 줘. @가입 병합된 후에','applied']])
  assert.deepEqual(json(await links.infer('k',text,load)),{needs:[{request:'r1',stage,goal:2,session:'a'}]},text);
});
test('a question, a topic or other context links nothing and asks nothing',async()=>{
 const {links}=page();let asked=0;
 const count=async()=>{asked++;return {choices}};
 for(const text of ['가입 작업 반영 후에 뭐가 바뀌었어?','가입 작업 반영 후 변경 내용을 설명해 줘','가입 화면을 고쳐 줘','가입 완료 후 메일을 보내는 기능을 추가해 줘','a.js를 반영 후에 고쳐 줘'])
  assert.equal(await links.infer('k',text,count),null,text);
 assert.equal(asked,0);
 assert.equal(await links.infer('k','@README 반영 후에 고쳐 줘',count),null);
});
test('an unclear task keeps the message until the user chose, none included',async()=>{
 const {seen,links}=page();let again=0;
 const text='회원 작업 반영 후에 고쳐 줘',go=()=>links.settle('k',text,load,undefined,()=>again++);
 assert.equal(await go(),false);
 assert.equal(seen.modal.name,'links');assert.equal(links.take('k'),null);
 await go();await submit(seen);
 assert.equal(again,1);assert.equal(await go(),true);assert.equal(links.take('k'),null);
 // Two conversations of one name are never decided between.
 const same=await links.infer('k','가입 작업 반영 후에 고쳐 줘',load,()=>'가입');
 assert.deepEqual(json(same),{open:true});
 // The host could not say: the message is not sent without the link.
 assert.equal(await links.settle('k',text,async()=>{throw '연결 끊김'}),false);
});
