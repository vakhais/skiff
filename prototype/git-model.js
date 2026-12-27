'use strict';
// A target is a repository. A room is a grant to one conversation's place
// in it. Never let the order of rooms pick a previous team's checkout.
function gitSharedRepos(room,rooms){
 if(!room?.gitRead||room.offline)return [];
 const visible=rooms.filter(x=>x.peer===room.peer&&x.scope===room.scope&&x.gitRead&&!x.offline);
 const here=visible.find(x=>x.id===room.id&&x.start===room.start&&x.target===room.target);
 if(!here)return [];
 const main=here.parent?visible.find(x=>x.id===here.parent):here;
 const crew=main?.crewId&&main.crewId===here.crewId;
 const row=x=>({id:x.id,target:x.target||x.id,name:x.repo||x.name,start:x.start});
 const byRepo=new Map([[here.target||here.id,row(here)]]);
 // Older catalogs without a team identity can only select ordinary main
 // conversations. A withdrawn worker grant must not fall through to one.
 const candidates=visible.filter(x=>x.target&&!x.verification&&(crew?
  x.id===main.id||x.parent===main.id&&x.crewId===main.crewId:
  !here.parent&&!x.parent&&!x.worktree&&!x.crewId));
 candidates.sort((a,b)=>a.target.localeCompare(b.target)||Number(!!a.parent)-Number(!!b.parent)||
  Number(!!b.gitMerged)-Number(!!a.gitMerged)||(a.position??Infinity)-(b.position??Infinity)||a.id.localeCompare(b.id));
 for(const x of candidates){
  if(byRepo.has(x.target))continue;
  const next=row(x);
  if(here===main&&x.parent&&x.gitMerged===true){
   next.via={session:main.id,start:main.start,crewId:main.crewId,target:x.target}
  }
  byRepo.set(x.target,next)
 }
 return [...byRepo.values()]
}
// Assign a lane to each parent still to come in a topological log. Use the
// same lane for a first parent until two paths converge on an existing lane.
function gitLanes(commits){
 let pending=[];
 return commits.map(c=>{
  const before=pending.slice();
  let index=pending.indexOf(c.id);
  if(index<0){index=pending.length;pending.push(c.id)}
  pending.splice(index,1);
  for(const [i,p] of c.parents.entries()){
   if(!pending.includes(p))pending.splice(index+i,0,p)
  }
  const lanes=new Map(pending.map((id,i)=>[id,i])),edges=[];
  for(const [i,id] of before.entries()){
   if(id===c.id)edges.push([i,index,0,0.5]);
   else if(i<7||lanes.get(id)<7)edges.push([i,lanes.get(id),0,1])
  }
  for(const p of c.parents)edges.push([index,lanes.get(p),0.5,1]);
  return {index,edges,width:Math.max(index+1,before.length,pending.length)}
 })
}
// Preserve patch text verbatim. Only hunk content participates in line
// numbering and +/- totals. In particular '---' and '+++' headers don't.
function patchRows(raw,fresh){
 let left=1,right=1,active=fresh,added=0,removed=0;
 const lines=raw.split('\n');
 if(lines.at(-1)==='')lines.pop();
 const rows=lines.map(line=>{
  const h=line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
  if(!fresh&&h){left=+h[1];right=+h[2];active=true;return {cls:'hunk',line}}
  if(active&&(fresh||line.startsWith('+'))){added++;return {cls:'add',b:right++,line:fresh?'+'+line:line}}
  if(active&&line.startsWith('-')){removed++;return {cls:'remove',a:left++,line}}
  if(active&&line.startsWith(' '))return {a:left++,b:right++,line};
  return {cls:'meta',line}
 });
 return {rows,added,removed}
}
// Page offsets are Git's scan cursors, not counts of matched commits.
// Keep only a small window of rows in the DOM (and detached window IPC).
function gitPage(view,result,offset,append){
 if(!append||view.commits.length+result.commits.length>320){
  if(append)view.previous.push(...view.starts);
  view.commits=[];view.starts=[];view.selected=-1;view.detail=view.patch=null;view.file=-1;
  view.page='list'
 }
 const seen=new Set(view.commits.map(c=>c.id));
 view.starts.push(offset);
 view.commits.push(...result.commits.filter(c=>!seen.has(c.id)));
 view.offset=result.next;view.logClipped=result.clipped
}
function gitEndpoints(branches,from,to){
 const find=name=>branches.find(b=>b.name===name);
 const a=find(from)||find('main')||find('master')||branches[0];
 const b=find(to)||branches.find(b=>b.id!==a?.id)||branches.find(b=>b!==a);
 return [a,b]
}
// An editable locator, never an implicit file grant or a copy of patch text.
// The same choice as a pointer (refs.js). A host has a file as a commit has it
// or as it is in the folder, so what is staged, deleted or in another folder
// (`worker`) is not offered: another version would take its place. `seen`: the
// version of the folder that is shown, any other one is refused.
function gitCite(kind,{id,worker,remote,seen},commit,file,range){
 const of=remote?{}:{project:id},whole=x=>/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(x||'');
 if(kind==='commit')return whole(commit?.id)?{kind:'commit',source:{...of,commit:commit.id}}:null;
 if(kind!=='file'||!file?.path||file.locked||file.change==='D')return null;
 const rev=file.kind==='commit'?commit?.id:file.kind==='compare'?range?.to:null;
 if(file.kind==='commit'||file.kind==='compare')return whole(rev)?{kind:'file',source:{...of,path:file.path,rev}}:null;
 return worker||file.kind==='index'?null:{kind:'file',...(typeof seen==='string'?{seen}:{}),source:{...of,path:file.path}}
}
function gitReference(kind,repo,commit,file,range,worker){
 if(!repo||!['commit','file','diff'].includes(kind))return '';
 const ref={git:kind,repo};
 if(kind==='commit'||file?.kind==='commit'){
  if(!commit?.id)return '';
  ref.commit=commit.id
 }
 if(kind!=='commit'){
  if(!file?.path||file.locked)return '';
  ref.path=file.path;
  if(file.kind==='compare'){
   if(!range?.from||!range.to)return '';
   ref.from=range.from;ref.to=range.to
  }else if(file.kind!=='commit'){
   ref.source=file.kind;
   if(worker)ref.worktree=worker
  }
 }
 // Literal @names in file paths must not alter the team router's repo list.
 return '@'+JSON.stringify(ref).replaceAll('@','\\u0040')
}
