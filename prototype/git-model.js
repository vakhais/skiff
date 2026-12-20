'use strict';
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
