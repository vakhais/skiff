'use strict';
// A project identifies a set of repositories across machines. Each membership
// keeps its original host scope, checkout IDs, session IDs and tool authority.
const validRepoKey=key=>typeof key==='string'&&/^[0-9a-f]{64}$/.test(key);
function projectIdentity(roots,count){
 const keys=roots.map(r=>r.repoKey).filter(validRepoKey).sort();
 if(!count||keys.length!==count||roots.length!==count||new Set(keys).size!==count)return null;
 return 'repos/'+keys.join('.');
}
function compareRegistration(a,b){
 const date=p=>Number.isSafeInteger(p.registeredAt)&&p.registeredAt>0?p.registeredAt:Number.MAX_SAFE_INTEGER;
 return date(a)-date(b)||(a.scope<b.scope?-1:a.scope>b.scope?1:0);
}
function projectGroups(locals, rooms, overrides={}, targets=[]){
 const all=new Map(),groups=[],auto=new Map();
 // The catalog can beat the first-send receipt. Keep the selected draft's
 // key until the queue has durably moved its messages to the new session.
 const request=(r,id)=>JSON.stringify([r.peer,r.target,id]);
 const pending=new Set(rooms.filter(r=>r.unmade&&r.peer&&r.id).map(r=>request(r,r.id)));
 for(const g of locals)all.set('local/'+g.id,{key:'local/'+g.id,scope:'p:'+g.id,registeredAt:g.registeredAt,name:g.name,local:g,roots:g.roots,count:g.ids?.length??g.roots.length,rooms:[]});
 // Count checkout identities once even with many sessions or none.
 for(const r of [...targets,...rooms]){
  if(r.scope?.startsWith('b:'))continue;
  if(r.session&&!r.parent&&!r.unmade&&r.createKey&&pending.has(request(r,r.createKey)))continue;
  const scoped=r.scope?.startsWith('p:');
  if(!r.peer){
   const local=scoped&&all.get('local/'+r.scope.slice(2));
   if(local)local.rooms.push(r);
   continue
  }
  const key=JSON.stringify([r.peer,scoped?r.scope:r.id]);
  if(!all.has(key))all.set(key,{key,scope:r.scope,registeredAt:r.registeredAt,name:r.group||r.name,peer:r.peer,host:r.host,count:scoped?r.repoCount:0,roots:[],rooms:[]});
  const p=all.get(key);
  if(r.repoCount!==p.count)p.count=0;
  if(r.choices){p.roots.push(r);(p.targets??=[]).push(r)}
  else{
   if(!r.session||!p.roots.some(t=>t.id===r.target))p.roots.push(r);
   p.rooms.push(r)
  }
 }
 const hosts=new Map(),ambiguous=new Set();
 for(const p of all.values()){
  p.keys=p.roots.map(r=>r.repoKey).filter(validRepoKey);
  p.signature=projectIdentity(p.roots,p.count);
  if(!p.signature||overrides[p.key])continue;
  // Never pick one of two independent registrations on the same host by
  // accident. This must yield the same result as seen from either machine.
  const seen=hosts.get(p.signature)||new Set();
  if(seen.has(p.peer))ambiguous.add(p.signature);
  seen.add(p.peer);hosts.set(p.signature,seen)
 }
 const membership=new Map();
 function place(p){
  if(membership.has(p.key))return membership.get(p.key);
  const rule=overrides[p.key];
  const target=p.peer&&rule&&all.get(rule);
  let g;
  if(target&&target!==p&&!overrides[target.key])g=place(target);
  const identity=!rule&&p.signature&&!ambiguous.has(p.signature)?p.signature:null;
  if(!g&&identity)g=auto.get(identity);
  if(!g){
   g={key:p.key,id:identity||p.key,name:p.name,local:p.local,members:[],rooms:[],targets:[]};groups.push(g);
   if(identity)auto.set(identity,g)
  }
  g.members.push(p);g.rooms.push(...p.rooms);g.targets.push(...(p.targets||[]));membership.set(p.key,g);return g
 }
 for(const p of all.values())place(p);
 for(const g of groups){
  // A manual link follows the chosen project, even if the linked checkout
  // was created earlier. Only equivalent registrations elect the default.
  g.members.sort((a,b)=>Number(!!overrides[a.key])-Number(!!overrides[b.key])||compareRegistration(a,b));
  g.primary=g.members[0];
  if(auto.has(g.id))g.name=g.primary.name;
  for(const m of g.members)m.targets?.sort((a,b)=>(a.repoOrder??Infinity)-(b.repoOrder??Infinity))
 }
 // Links point at a registration, which may differ from the first host.
 const candidates=p=>groups.filter(g=>g.key!==p.key&&!overrides[g.key]&&all.get(g.key).peer!==p.peer);
 const overlap=(p,g)=>all.get(g.key).keys.some(k=>p.keys.includes(k));
 const suggested=p=>!overrides[p.key]&&membership.get(p.key)?.key===p.key&&candidates(p).some(g=>overlap(p,g));
 const forLocal=id=>membership.get('local/'+id);
 const forRoom=r=>membership.get(r.peer?JSON.stringify([r.peer,r.scope?.startsWith('p:')?r.scope:r.id]):'local/'+r.scope?.slice(2));
 return {groups,all,candidates,overlap,suggested,forLocal,forRoom}
}
// Remember only where a shared project normally starts. A hint may delay
// selection during discovery, never supply a path, permission or target.
function projectOwners(groups,previous,pending){
 const owners={};
 for(const [id,peer] of Object.entries(previous))if(pending(peer))owners[id]=peer;
 for(const g of groups){
  if(g.members.length<2||!g.id.startsWith('repos/')||owners[g.id])continue;
  if(g.primary.peer&&g.primary.registeredAt)owners[g.id]=g.primary.peer
 }
 return owners
}
if(typeof module!=='undefined'&&module.exports)module.exports=Object.assign(projectGroups,{projectOwners});
