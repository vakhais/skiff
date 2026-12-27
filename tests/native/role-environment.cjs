'use strict';
// The provider can obtain its receipt only from the local MCP tool. In this
// mode the tool uses a package created by the actual project setup command.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const ready=dir=>path.join(dir,'node_modules','fixture-dependency','index.json');
if(require.main===module){
 const log=process.argv[2],dir=fs.readFileSync(log+'.folder','utf8');
 const proof=JSON.parse(fs.readFileSync(ready(dir),'utf8'));
 assert.equal(proof.folder,path.basename(dir));
 process.argv[4]=proof.receipt;
 require('./inventory-probe.cjs')
}

module.exports=function environment(repo,command,log){
 const at=(...parts)=>path.join(repo,...parts);
 const git=(...args)=>execFileSync('git',['-c','core.hooksPath='+at('.no-hooks'),'-c','commit.gpgsign=false',
  '-c','user.name=Fixture','-c','user.email=test@example.invalid',...args],{cwd:repo,windowsHide:true,encoding:'utf8',stdio:'pipe'});
 git('init','-b','main');
 fs.writeFileSync(at('.gitignore'),'.codex/\n.mcp.json\nnode_modules/\n');
 fs.writeFileSync(at('package.json'),JSON.stringify({name:'local-test',private:true,scripts:{prepare:'node prepare.cjs'}}));
 fs.writeFileSync(at('prepare.cjs'),[
  "const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');",
  "const folder=path.basename(process.cwd()),dir=path.join('node_modules','fixture-dependency');",
  "fs.mkdirSync(dir,{recursive:true});",
  "fs.appendFileSync('node_modules/runs','1\\n');",
  "fs.writeFileSync(path.join(dir,'index.json'),JSON.stringify({folder,receipt:randomUUID().replaceAll('-','').slice(0,12)}));"
 ].join('\n'));
 git('add','.gitignore','package.json','prepare.cjs');
 git('commit','-qm','Local environment');
 let batch;
 return {
  probe:__filename,
  async grant(project){
   const view=await command('environment',{action:'set',project,prepare:'node prepare.cjs',workers:true});
   assert.equal(view.workers,true);assert.equal(view.approved,true)
  },
  async start(project,session,workers,targets){
   const {value}=await command('git',{request:{session,project,action:'start',tier:4,workers:workers.map(w=>w.uid)}});
   assert.ok(value?.id);
   const folder=id=>path.join(path.dirname(repo),'worktrees',id);
   batch=folder(value.id);
   for(const [i,w] of workers.entries()){
    const t=targets[i];
    assert.equal(w.needsEnvironment,true,'The planner must identify required installations');
    w.worktree=true;t.dir=folder(w.uid);
    assert.ok(fs.existsSync(path.join(t.dir,'.git')));
    assert.ok(!fs.existsSync(ready(t.dir)));
    fs.writeFileSync(log(t)+'.folder',t.dir,{flag:'wx'})
   }
  },
  check(t,resuming){
   const {folder,receipt}=JSON.parse(fs.readFileSync(ready(t.dir),'utf8'));
   assert.equal(folder,path.basename(t.dir));
   assert.equal(fs.readFileSync(path.join(t.dir,'node_modules','runs'),'utf8'),'1\n');
   if(resuming)assert.equal(receipt,t.receipt);else t.receipt=receipt;
   assert.ok(!fs.existsSync(ready(repo))&&!fs.existsSync(ready(batch)));
   assert.equal(git('status','--porcelain'),'');
   console.log(t.provider,'setup',resuming?'reused after restart':'one fresh install')
  }
 }
};
