'use strict';
// Run the production planner, worker factory and workspace serializer without
// a window. The harness owns each read-only checkout and schedules turns itself.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{randomUUID}=require('node:crypto');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../../prototype',file),'utf8');
const codex=read('codex.js');
const source=['scheduler.js','project-roles.js','team.js'].map(read).join('\n')+'\n'+
 codex.slice(codex.indexOf('function turnWorkspace('),codex.indexOf('function turnSources('));
module.exports=function planner({command,turn,models,roots,defaults,mode=2}){
 const env={desktop:{enabled:true},crypto:{randomUUID},localHost:()=>({command,turn}),
  liveRuns:new Map(),planSessions:new Set(),pickedFiles:new Map(),places:{main:()=>null},
  modelDefault:()=>defaults,state:{workerDefaults:defaults},agentModels:models,agentProviders:Object.keys(models).map(id=>({id,ready:true})),
  modelOf:s=>s.agentModel||models[s.provider][0].id,modeOf:()=>mode,agentOn:()=>mode>=2,projectFor:()=>({roots,ids:roots.map(r=>r.id),testCommand:'node smoke.mjs'}),
  promptTitle:t=>t,providerIndex:()=>0,newSession:(name,model,parent)=>({name,model,parent}),
  reviewView:{beforeTeam(){}},turnRefs:()=>[],imagePayload:()=>({}),turnText:s=>s.draft,
  sameRefs:()=>true,running:()=>false,usedSlots:()=>0,retryReadyQueues(){},holdTeamMerge:()=>false};
 return vm.runInNewContext(source+
  '\nteamPaint=()=>{};runTeam=async(s,t)=>{s.children=t.slots.map((_,i)=>Object.assign(plannedWorker(s,t,0,i),{localId:t.repoIds?.[i]||s.localId}))};'+
  '\n({dispatchMain,turnWorkspace,resolveWorker,multiPlan,projectRoles})',env)
}
