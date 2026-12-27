'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=['project-roles-editor.js','project-mcp.js'].map(file=>fs.readFileSync(path.join(__dirname,file),'utf8')).join('\n');
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const common={key:'common',name:'Lookup',source:'codex',scope:'user',transport:'stdio',revision:'new',target:'reader'};
const repo={key:'same',revision:'v1',source:'claude',name:'Repo',scope:'project',transport:'http'};
function setup(skills=false){
 const tag=skills?'skills':'mcp';
 const roots=[{id:'p',name:'<alpha>'},{id:'q',name:'Beta'}],edit={editing:true,ids:['p','q']},calls=[];
 const rows=roots.map(({id})=>({project:id,version:'',managed:false,shared:false,pins:[],catalog:{entries:[common,{...repo,target:id}]}}));
 const ctx={ic:()=>'',desktop:{enabled:true},localRoots:roots,esc,localHost:()=>({command:async(name,args)=>{
  calls.push({name,...JSON.parse(JSON.stringify(args))});
  if(name!==(skills?'projectSkills':'projectMcp'))throw Error('unexpected command');
  if(args.op==='list')return {projects:rows.filter(r=>args.projects.includes(r.project))};
  return {versions:{p:'v2',q:'v2'}}
 }})};
 vm.runInNewContext(source+';globalThis.api=projectAssignments',ctx);
 const mount=()=>{
  const share={},body={innerHTML:'',querySelector:sel=>sel.includes('"share"')?{...share,focus(){}}:null},status={classList:{toggle(){}}};
  const panel={dataset:{},open:false,querySelector:s=>s==='[data-'+tag+'-body]'?body:status};
  const page={querySelector:s=>s==='[data-'+tag+']'?panel:null,contains:el=>el===panel};
  ctx.api.mount(page,edit);
  return {body,panel,status,async open(){panel.open=true;await panel.ontoggle()},
   set:(key,value,checked=false)=>body.onchange({target:{dataset:{[tag+'Field']:key},value,checked}})}
 };
 return {ctx,api:ctx.api,edit,rows,mount,calls}
}
test('registration and unopened settings have no MCP read or write side effects',async()=>{
 const {api,ctx,edit,mount,calls}=setup();
 assert.equal(api.group({...edit,editing:false}),'');
 assert.match(api.group(edit),/MCP 서버/);
 const ui=mount();await api.save(edit);
 assert.equal(calls.length,0);
 await ui.open();assert.match(ui.body.innerHTML,/CLI 기본값/);assert.doesNotMatch(ui.body.innerHTML,/Lookup/);
 await api.save(edit);assert.equal(calls.length,1);
 ctx.desktop.enabled=false;assert.equal(api.group(edit),'')
});
test('project-wide user assignment, narrowed override, per-repo selections and a single atomic save',async()=>{
 const {api,edit,mount,calls}=setup(),ui=mount();
 await ui.open();ui.set('mode','pick');
 assert.equal((ui.body.innerHTML.match(/>Lookup</g)||[]).length,1);
 assert.doesNotMatch(ui.body.innerHTML,/<alpha>/);
 ui.set('role0','main');ui.set('role1','worker');ui.set('filter','q');ui.set('role0','both');ui.set('share','',true);
 ui.set('filter','');assert.match(ui.body.innerHTML,/레포별 설정/);
 assert.equal(api.pending(edit),true);
 const recreated=mount();await recreated.open();
 assert.match(recreated.body.innerHTML,/레포별 설정/);
 await api.save(edit);assert.equal(api.pending(edit),false);
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1].projects,[
  {project:'p',version:'',managed:true,shared:false,picks:[{key:'common',revision:'new',role:'main'},{key:'same',revision:'v1',role:'worker'}]},
  {project:'q',version:'',managed:true,shared:true,picks:[{key:'common',revision:'new',role:'both'}]}
 ]);
 assert.deepEqual(Object.keys(edit),['editing','ids'])
});
test('no silent reapproval of changed or missing entries, stale rows can be removed',async()=>{
 const {rows,api,edit,mount,calls}=setup();edit.ids=['p'];
 Object.assign(rows[0],{managed:true,pins:[{...common,revision:'old',role:'main'},{key:'gone',name:'<hidden>',revision:'old',role:'both'}]});
 const ui=mount();await ui.open();
 assert.match(ui.body.innerHTML,/다시 선택/);assert.doesNotMatch(ui.body.innerHTML,/<hidden>/);
 assert.equal(api.pending(edit),false);
 ui.set('role0','main');ui.set('role2','');await api.save(edit);
 assert.deepEqual(calls.at(-1).projects[0].picks,[{key:'common',revision:'new',role:'main'}])
});
test('empty managed set differs from CLI defaults and disconnected repos are not saved',async()=>{
 const {api,edit,mount,calls}=setup(),ui=mount();
 await ui.open();ui.set('mode','pick');edit.ids=['p'];await api.save(edit);
 assert.deepEqual(calls.at(-1).projects,[{project:'p',version:'',managed:true,shared:false,picks:[]}]);
 const next=mount();await next.open();next.set('share','',true);next.set('role0','both');next.set('mode','default');
 await api.save(edit);assert.deepEqual(calls.at(-1).projects,[{project:'p',version:'v2',managed:false,shared:false,picks:[]}])
});
test('AGY compatibility follows repository and role without changing selection',async()=>{
 const {api,rows,edit,mount}=setup();
 rows[0].catalog.entries[1].source='antigravity';
 const ui=mount();await ui.open();assert.doesNotMatch(ui.body.innerHTML,/data-mcp-agy/);
 ui.set('mode','pick');assert.match(ui.body.innerHTML,/data-mcp-agy.*메인과 워커/);
 ui.set('role1','main');assert.match(ui.body.innerHTML,/워커에서 AGY/);
 ui.set('filter','q');assert.doesNotMatch(ui.body.innerHTML,/data-mcp-agy/);
 ui.set('filter','p');ui.set('role1','both');assert.doesNotMatch(ui.body.innerHTML,/data-mcp-agy/);
 assert.equal(api.pending(edit),true)
});
test('stale load and failed save never erase a choice or replace another editor',async()=>{
 const {api,ctx,rows,edit,mount}=setup();
 let finish;
 const stale=mount(),oldHost=ctx.localHost;
 ctx.localHost=()=>({command:()=>new Promise(ok=>finish=ok)});
 const request=stale.open();ctx.localHost=oldHost;
 const ui=mount();await ui.open();ui.set('mode','pick');ui.set('role0','both');
 finish({projects:rows});await request;
 assert.equal(stale.body.innerHTML,'');assert.equal(api.pending(edit),true);
 ctx.localHost=()=>({command:async()=>({})});
 await assert.rejects(api.save(edit));assert.equal(api.pending(edit),true)
});
test('skills have no required mode, no implicit sharing, and one role per selected source',async()=>{
 const {api,edit,mount,calls}=setup(true);
 assert.equal(api.group({...edit,editing:false}),'');
 assert.match(api.group(edit),/스킬/);
 const ui=mount();await api.save(edit);assert.equal(calls.length,0);
 await ui.open();
 assert.doesNotMatch(ui.body.innerHTML,/CLI 기본값|data-skills-field="share"/);
 assert.equal((ui.body.innerHTML.match(/>Lookup</g)||[]).length,1);
 assert.equal((ui.body.innerHTML.match(/>Repo</g)||[]).length,2);
 ui.set('role1','worker');ui.set('share','',true);ui.set('role0','main');
 await api.save(edit);
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1].projects,[
  {project:'p',version:'',managed:true,shared:true,picks:[{key:'common',revision:'new',role:'main'},{key:'same',revision:'v1',role:'worker'}]},
  {project:'q',version:'',managed:true,shared:false,picks:[{key:'common',revision:'new',role:'main'}]}
 ]);
 ui.set('role0','');ui.set('role1','');
 await api.save(edit);
 assert.deepEqual(calls[2].projects,['p','q'].map(project=>({project,version:'v2',managed:false,shared:false,picks:[]})));
 assert.deepEqual(Object.keys(edit),['editing','ids'])
});
test('a skill assignment follows the current edition without marking the draft dirty',async()=>{
 const {rows,api,edit,mount,calls}=setup(true);edit.ids=['p'];
 Object.assign(rows[0],{managed:true,pins:[{...common,revision:'old',role:'main'}]});
 const ui=mount();await ui.open();
 assert.doesNotMatch(ui.body.innerHTML,/다시 선택/);
 assert.match(ui.body.innerHTML,/value="main" selected/);
 await api.save(edit);assert.equal(calls.length,1);
 ui.set('role1','worker');await api.save(edit);
 assert.equal(calls[1].projects[0].picks[0].revision,'new')
});
test('unavailable skills cannot be newly chosen and a missing source can still be removed',async()=>{
 const {rows,api,edit,mount,calls}=setup(true);edit.ids=['p'];
 Object.assign(rows[0],{managed:true,pins:[{key:'gone',name:'<hidden>',revision:'old',role:'both'}]});
 rows[0].catalog.entries[1]={...repo,unavailable:'수동 전용'};
 const ui=mount();await ui.open();
 assert.match(ui.body.innerHTML,/수동 전용/);
 assert.doesNotMatch(ui.body.innerHTML,/<hidden>/);
 assert.match(ui.status.textContent,/지정/);
 assert.ok(ui.body.innerHTML.indexOf('&lt;hidden>')<ui.body.innerHTML.indexOf('Lookup'));
 ui.set('role0','both');assert.equal(api.pending(edit),false);
 ui.set('role0','');await api.save(edit);
 assert.equal(calls[1].projects[0].managed,false)
});
test('combined saves retain both drafts on conflict, and ignore edits during the in-flight save',async()=>{
 const {ctx,api,edit,mount,rows}=setup(true);edit.ids=['p'];
 const ui=mount();await ui.open();ui.set('role0','worker');
 const body={querySelector:()=>null},status={classList:{toggle(){}}};
 const panel={open:false,dataset:{},querySelector:s=>s==='[data-mcp-body]'?body:status};
 const send=(key,value)=>body.onchange({target:{dataset:{mcpField:key},value}});
 ctx.localHost=()=>({command:async()=>({projects:rows.slice(0,1)})});
 api.mount({querySelector:s=>s==='[data-mcp]'?panel:null,contains:()=>true},edit);
 panel.open=true;await panel.ontoggle();send('mode','pick');send('role1','main');
 let resolve,request;
 ctx.localHost=()=>({command:(name,args)=>{request={name,args};return new Promise(ok=>resolve=ok)}});
 const first=api.save(edit);
 await assert.rejects(api.save(edit));ui.set('role0','main');send('role1','');
 resolve({versions:{p:'next'}});
 await assert.rejects(first);assert.equal(api.pending(edit),true);
 const retry=api.save(edit);
 assert.equal(request.name,'projectSkills');
 assert.equal(request.args.mcp[0].picks[0].role,'main');
 assert.equal(request.args.projects[0].picks[0].role,'worker');
 assert.equal(request.args.projects[0].version,'');
 resolve({versions:{p:'next'},mcpVersions:{p:'other'}});await retry;
 assert.equal(api.pending(edit),false);
 assert.equal(ui.status.textContent,'');assert.equal(status.textContent,'')
});
