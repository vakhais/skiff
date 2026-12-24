'use strict';
// index.html loads classic scripts, which share one global scope. A name two of
// them declare stops the later file from running at all, or, for a function,
// silently replaces the first. Tests that load a file alone cannot see either.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replace(/\r\n/g,'\n');
const files=[...read('index.html').matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
const page=files.map(name=>({name,code:read(name)}));

// Parses the scripts as one scope and names the file that redeclares something.
function collision(scripts){
 const starts=[];let source='',line=1;
 for(const s of scripts){
  const text=';'+s.code+'\n';
  starts.push({name:s.name,line});source+=text;line+=text.split('\n').length-1;
 }
 try{new vm.Script(source,{filename:'page.js'});return null}
 catch(e){
  const at=Number(/page\.js:(\d+)/.exec(e.stack)?.[1]);
  const s=starts.findLast(x=>x.line<=at);
  return (s?s.name+':'+(at-s.line+1)+' ':'')+e.message;
 }
}
// Functions and vars a script puts on the global object. They are created before
// its first statement, so the throw keeps the script itself from running.
function shared(s){
 const box=vm.createContext({});
 const strict=/^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*['"]use strict['"]/.test(s.code)?"'use strict';":'';
 assert.throws(()=>vm.runInContext(strict+'throw 0;'+s.code,box),e=>e===0,s.name);
 return Object.getOwnPropertyNames(box);
}
function replaced(scripts){
 const owner=new Map(),twice=[];
 for(const s of scripts)for(const name of shared(s)){
  if(owner.has(name))twice.push(name+': '+owner.get(name)+', '+s.name);else owner.set(name,s.name);
 }
 return twice;
}

test('the scripts of index.html declare no name twice',()=>{
 assert.ok(files.includes('connections.js')&&files.includes('environments.js'));
 assert.equal(new Set(files).size,files.length);
 for(const s of page)assert.equal(collision([s]),null);
 assert.equal(collision(page),null);
 assert.deepEqual(replaced(page),[]);
});

test('the smoke scripts bundle.cjs swaps in parse inside their wrapper',()=>{
 const sets=[...read('bundle.cjs').matchAll(/read\('[^']+\.js'\)(?:\+'\\n'\+read\('[^']+\.js'\))*/g)]
  .map(m=>[...m[0].matchAll(/read\('([^']+)'\)/g)].map(x=>x[1]));
 sets.push(['native-smoke.js']);
 assert.ok(sets.length>10);
 // Like bundle.cjs: one replacement per page, in a function of its own, so its
 // names cannot collide with the page but do with each other.
 for(const set of sets){
  const code='workspaceReady.then(()=>{\n'+set.map(read).join('\n')+'\n});';
  assert.equal(collision([{name:set.join('+'),code}]),null);
 }
});

test('the checks catch a repeated constant and a replaced function',()=>{
 const a={name:'a.js',code:"'use strict';\nconst list=[];\nfunction open(){}"};
 assert.match(collision([a,{name:'b.js',code:"'use strict';\n\nconst list=1;"}]),/^b\.js:3 .*'list' has already been declared/);
 assert.match(collision([a,{name:'b.js',code:'const open=1;'}]),/^b\.js:1 .*'open' has already been declared/);
 const again={name:'b.js',code:"'use strict';function open(){}"};
 assert.equal(collision([a,again]),null);
 assert.deepEqual(replaced([a,again]),['open: a.js, b.js']);
 // Names inside a file's own function are not shared.
 assert.equal(collision([a,{name:'b.js',code:'(()=>{const list=1;function open(){}})()'}]),null);
});
