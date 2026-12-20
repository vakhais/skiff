'use strict';
// Only bootstrap new, independent repositories. A previous lab, even an
// empty folder, must never be reinitialised or overwritten.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const projects=[
 ['infra','실행 환경 · 통합 테스트'],
 ['db','PostgreSQL 마이그레이션 · 테스트 데이터'],
 ['api','Fastify API · 요청 기록'],
 ['front','React · TypeScript 웹 앱']
];
function create(target=path.resolve(__dirname,'../../skiff-lab')){
 const parent=fs.realpathSync.native(path.dirname(path.resolve(target)));
 const root=path.join(parent,path.basename(path.resolve(target)));
 const rel=path.relative(fs.realpathSync.native(path.resolve(__dirname,'..')),root);
 if(!rel||(!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)))throw Error('Skiff 저장소 바깥의 새 폴더를 지정하세요.');
 if(fs.existsSync(root))throw Error('이미 있는 폴더를 유지합니다. 다른 경로를 지정하세요.');
 const write=(name,data)=>fs.writeFileSync(path.join(root,name),data,{flag:'wx'});
 const json=(name,value)=>write(name,JSON.stringify(value,null,2)+'\n');
 fs.mkdirSync(root);
 const scripts=Object.fromEntries(['setup','start','stop','status','seed','reset','check','sql','build'].map(action=>['lab:'+action,'node lab.infra/lab.mjs '+action]));
 json('package.json',{name:'skiff-lab',private:true,scripts});
 json('skiff.project.json',{version:1,name:'Skiff Lab',repos:projects.map(([name,role])=>({path:'lab.'+name,role})),testCommand:'node verify.mjs'});
 write('.gitignore','.skiff-lab/\nnode_modules/\n.env*\n*.log\n');
 fs.copyFileSync(path.join(__dirname,'README.md'),path.join(root,'README.md'));
 for(const [name] of projects){
  const dir=path.join(root,'lab.'+name);
  fs.cpSync(path.join(__dirname,'blueprint',name),dir,{recursive:true,
   filter:source=>!['node_modules','.git','dist','.env','.skiff-lab'].includes(path.basename(source))});
  write('lab.'+name+'/.gitignore','node_modules/\ndist/\n.env*\n*.log\n.DS_Store\n');
  write('lab.'+name+'/.gitattributes','* text=auto eol=lf\n');
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath='+path.join(root,'.no-hooks'),
   '-c','user.name=Skiff Lab','-c','user.email=lab@example.invalid','-c','tag.gpgSign=false',
   '-c','commit.gpgSign=false',...args],{cwd:dir,windowsHide:true,stdio:'pipe',encoding:'utf8'});
  git('init','-q','-b','main');
  git('add','--','.');
  git('commit','-q','-m','Skiff Lab · '+name+' 기준 환경');
  git('tag','lab-v1');
 }
 return root
}
module.exports={create};
if(require.main===module){
 try{console.log('Skiff Lab 생성 완료\n'+create(process.argv[2])+'\n\nnpm run lab:setup\nnpm run lab:start\nnpm run lab:check')}
 catch(e){console.error(e.message);process.exitCode=1}
}
