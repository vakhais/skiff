'use strict';
const {fixture}=require('./fixture.cjs'),{create}=require('../../lab/create.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
function prepare(root){
 const dir=path.join(root,'lab.front');
 const git=(actor,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(root,'.no-hooks'),'-c','user.name='+actor,'-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true});
 function edit(file,text,actor,message){
  fs.writeFileSync(path.join(dir,file),text+'\n');
  if(actor){git(actor,'add','--',file);git(actor,'commit','-qm',message)}
 }
 edit('src/tasks.ts','export type Task = { ownerId: number, title: string }','김다연','업무에 담당자 정보 추가');
 git('Lab','switch','-qc','feature/my-tasks');
 edit('src/filters.ts','import type { Task } from "./tasks"\n\nexport function filterTasks(tasks: Task[], query: string) {\n  return tasks.filter(task => task.title.includes(query))\n}','김다연','검색 결과에서 다른 목록의 항목 제외');
 const filter='import type { Task } from "./tasks"\n\nexport function filterTasks(\n  tasks: Task[],\n  query: string,\n  mineOnly: boolean,\n  memberId: number\n) {\n  return tasks.filter(task =>\n    task.title.includes(query) &&\n    (!mineOnly || task.ownerId === memberId)\n  )\n}';
 edit('src/filters.ts',filter,'이진우','내 업무만 보기와 검색 조건 함께 적용');
 git('Lab','switch','-q','main');
 edit('src/labels.ts',"export const title = '업무 보드'",'서현','보드 제목을 공통 문구로 분리');
 git('Skiff Lab','merge','--no-ff','-qm','업무 보드에 담당자 필터 통합','feature/my-tasks');
 edit('src/filters.ts',filter.replace('includes(query)','includes(query.trim())'));
 git('Lab','add','--','src/filters.ts');
 edit('src/filters.ts',filter.replace('query: string','query: string = ""').replace('includes(query)','includes(query.trim())'));
 edit('src/filter.test.ts','// 담당자가 지정되지 않은 업무에 대한 테스트');
 edit('credentials.json','NEVER_RENDER')
}
async function check(){
 const run=fixture();
 try{
  run.register();
  const root=create(path.join(run.base,'lab'));prepare(root);
  const uid='b6734c60-202b-4e30-b64b-aed070d24a00',db=path.join(root,'lab.db'),tree=path.join(run.base,'worktrees',uid);
  const git=(cwd,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(root,'.no-hooks'),'-c','user.name=Lab','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd,stdio:'pipe',windowsHide:true});
  git(db,'worktree','add','-qb','skiff/'+uid,tree);
  fs.writeFileSync(path.join(tree,'worker.sql'),'SELECT 42 AS lab_marker;\n');
  // WKWebView suspends the external edit watcher in an invisible window.
  const extra=process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'};
  await run.phase('git',{extra,timeout:110000,progress:e=>{
   if(e.waiting==='external file refresh')fs.writeFileSync(path.join(root,'lab.front','src','outside.ts'),'// external edit\n')
   if(e.ready==='active worker review'){
    git(tree,'add','--','worker.sql');git(tree,'commit','-qm','lab worker review');
    git(db,'worktree','remove',tree)
   }
  }});
  if(fs.existsSync(tree))throw Error('Review created a checkout');
  console.log('Git UI: graph, search, comparison, references, external edits, permissions, diff, reviews, worktrees and docking passed')
 }finally{await run.cleanup()}
}
module.exports={prepare};
if(require.main===module)check().catch(e=>{console.error(e);process.exitCode=1});
