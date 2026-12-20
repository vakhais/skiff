'use strict';
// A group is a view only. Never substitute a sibling checkout for an unavailable host.
function projectGroups(locals, rooms, overrides={}, targets=[]){
 const all=new Map(),groups=[],auto=new Map();
 for(const g of locals)all.set('local/'+g.id,{key:'local/'+g.id,name:g.name,local:g,roots:g.roots,count:g.roots.length,rooms:[]});
 // Count checkout identities once even with many sessions or none.
 for(const r of [...targets,...rooms]){
  if(r.scope?.startsWith('b:'))continue;
  const scoped=r.scope?.startsWith('p:');
  if(!r.peer){
   const local=scoped&&all.get('local/'+r.scope.slice(2));
   if(local)local.rooms.push(r);
   continue
  }
  const key=JSON.stringify([r.peer,scoped?r.scope:r.id]);
  if(!all.has(key))all.set(key,{key,name:r.group||r.name,peer:r.peer,host:r.host,count:scoped?r.repoCount:0,roots:[],rooms:[]});
  const p=all.get(key);
  if(r.repoCount!==p.count)p.count=0;
  if(r.choices){p.roots.push(r);(p.targets??=[]).push(r)}
  else{
   if(!r.session||!p.roots.some(t=>t.id===r.target))p.roots.push(r);
   p.rooms.push(r)
  }
 }
 for(const p of all.values()){
  p.keys=p.roots.map(r=>r.repoKey).filter(key=>typeof key==='string'&&/^[0-9a-f]{64}$/.test(key)).sort();
  p.signature=p.keys.length&&p.keys.length===p.count&&p.roots.length===p.count?JSON.stringify(p.keys):null
 }
 const membership=new Map();
 function place(p){
  if(membership.has(p.key))return membership.get(p.key);
  const rule=overrides[p.key];
  const target=p.peer&&rule&&all.get(rule);
  let g;
  if(target&&target!==p&&!overrides[target.key])g=place(target);
  if(!g&&!rule&&p.signature&&!p.local)g=auto.get(p.signature);
  if(!g){
   g={key:p.key,name:p.name,local:p.local,members:[],rooms:[],targets:[]};groups.push(g);
   if(!rule&&p.signature&&!auto.has(p.signature))auto.set(p.signature,g)
  }
  g.members.push(p);g.rooms.push(...p.rooms);g.targets.push(...(p.targets||[]));membership.set(p.key,g);return g
 }
 for(const p of all.values())place(p);
 const candidates=p=>groups.filter(g=>g.key!==membership.get(p.key)?.key&&!overrides[g.key]&&g.members[0].peer!==p.peer);
 const overlap=(p,g)=>g.members[0].keys.some(k=>p.keys.includes(k));
 const suggested=p=>!overrides[p.key]&&membership.get(p.key)?.key===p.key&&candidates(p).some(g=>overlap(p,g));
 return {groups,all,candidates,overlap,suggested}
}
if(typeof module!=='undefined'&&module.exports)module.exports=projectGroups;
