'use strict';
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const {citeRef,citeQuery,isCite,createCiteDrafts,createStartIds,citeLines}=require('./refs.js');
const {mentionAt}=require('./mention.js');
const plain=v=>JSON.parse(JSON.stringify(v));

const store=(data={})=>({getItem:k=>data[k]??null,setItem(k,v){data[k]=v},data});
const made=(id,type='file')=>({cite:id,type,label:'a.txt',detail:'2–3줄'});

test('a chip names the material and keeps no text of it',()=>{
 const ref=citeRef({...made('1'),text:'secret'},'s');
 assert.deepEqual(ref,{cite:'1',type:'file',session:'s',icon:'FileCode2',label:'@파일 · a.txt · 2–3줄'});
 assert.ok(isCite(ref)&&!isCite({browserImage:'1'}))
});

const {citedCells,citedTabs}=require('./refs.js');

// A table as text in one line, and ranges as two places in it. Between cells
// there is one place that belongs to neither.
function grid(rows,order=rows.map((_,i)=>i)){
 let text='#';
 class Range{
  constructor(from=0,to=0){this.from=from;this.to=to}
  intersectsNode(n){return this.from<=n.to&&this.to>=n.from}
  selectNodeContents(n){this.from=n.from;this.to=n.to}
  get startContainer(){return this.from} get endContainer(){return this.to}
  setStart(at){this.from=at} setEnd(at){this.to=at}
  compareBoundaryPoints(how,other){return Math.sign(how===0?this.from-other.from:this.to-other.to)}
  cloneRange(){return new Range(this.from,this.to)}
  toString(){return text.slice(this.from,this.to).replaceAll('#','')}
 }
 const ownerDocument={createRange:()=>new Range()};
 const cell=(value,button)=>{const from=text.length;text+=value+'#';return {from,to:from+value.length,ownerDocument,querySelector:()=>button||null}};
 const made=rows.map((row,i)=>({dataset:{row:String(order[i])},cells:[...row.map(v=>cell(v)),cell('copy',{})]}));
 const last=made.at(-1).cells.at(-1).to,box={from:0,to:last+9};
 const table={from:1,to:last,tBodies:[{rows:made}],closest:()=>box};
 const pick=(...pairs)=>({rangeCount:pairs.length,isCollapsed:false,getRangeAt:i=>new Range(...pairs[i])});
 return {table,pick,last,at:(r,c)=>made[r].cells[c]}
}
const people=[['1','가나','x'],['2','다라','y'],['3','','z']];

test('a selection names exactly the cells it holds',()=>{
 const {table,pick,at,last}=grid(people),cut=(...x)=>citedCells(table,pick(...x));
 assert.deepEqual(cut([at(0,1).from,at(0,1).to]),{rows:[0],columns:[1]});
 // From the last cell of a row to the first of the next one: these two only.
 assert.deepEqual(cut([at(0,2).from,at(1,0).to]),{cells:[[0,[2]],[1,[0]]]});
 assert.deepEqual(cut([at(0,1).from+1,at(2,0).to]),{cells:[[0,[1,2]],[1,[0,1,2]],[2,[0]]]});
 // Whole rows are a rectangle. An empty cell counts when it is passed over.
 assert.deepEqual(cut([at(1,0).from,at(2,2).to]),{rows:[1,2],columns:[0,1,2]});
 // A triple click ends where the next cell begins.
 assert.deepEqual(cut([at(0,0).from,at(0,1).from]),{rows:[0],columns:[0]});
 assert.deepEqual(cut([at(0,0).to,at(0,1).to]),{rows:[0],columns:[1]});
 assert.deepEqual(cut([at(2,0).from,at(2,1).from]),{rows:[2],columns:[0]});
 assert.deepEqual(cut([at(0,0).from,at(0,0).to],[at(1,0).from,at(1,0).to]),{rows:[0,1],columns:[0]});
 assert.deepEqual(cut([0,last+9]),{rows:[0,1,2],columns:[0,1,2]})
});

test('sorted and filtered rows are named by their place in the result',()=>{
 const {table,pick,at}=grid([people[2],people[0]],[2,0]);
 assert.deepEqual(citedCells(table,pick([at(0,0).from,at(1,2).to])),{rows:[2,0],columns:[0,1,2]});
 assert.deepEqual(citedCells(table,pick([at(0,2).from,at(1,0).to])),{cells:[[2,[2]],[0,[0]]]})
});

test('a selection without a cell of the result is not the whole result',()=>{
 const {table,pick,at,last}=grid(people);
 const button=at(1,3);
 for(const bad of [[button.from,button.to],[last+2,last+5],[at(0,0).to,at(0,1).from]])assert.deepEqual(citedCells(table,pick(bad)),{bad:true});
 for(const none of [pick([last+20,last+30]),{rangeCount:0},{...pick([at(0,0).from,at(0,0).to]),isCollapsed:true}])assert.equal(citedCells(table,none),null);
 assert.equal(citedCells(null,pick([0,1])),null)
});

test('an open tab is named by its connection, without its address',()=>{
 const source={owner:'h',id:'c',revision:2,repo:'app'},tab={id:'t',name:'Lab Web',env:'개발',source,document:4,url:'http://x/?key=1'};
 // One whose document is not known cannot be held to it.
 const found=citedTabs([tab,{...tab,name:'other'},{...tab,source:{id:'c'}},{...tab,document:undefined}],'lab');
 assert.deepEqual(found,[{kind:'page',label:'Lab Web',detail:'개발',source:{project:'app',id:'c',revision:2,tab:'t',document:4}}]);
 assert.ok(!JSON.stringify(found).includes('key=1'))
});

test('chips of tool data say how much was picked',()=>{
 for(const [type,detail,label] of [['rows','2행 · 1열','@결과 · lab · 2행 · 1열'],['output','3줄','@출력 · lab · 3줄'],['page','개발','@브라우저 · lab · 개발']])
  assert.equal(citeRef({cite:'1',type,label:'lab',detail,rows:[['x']]},'s').label,label)
});

test('drafts stay with their recipient over a restart, and IDs get their names back',()=>{
 const disk=store(),one=createCiteDrafts(disk),ref=citeRef(made('1'),'a');
 one.set('a',[ref]);
 const two=createCiteDrafts(disk);
 assert.deepEqual(two.get('a'),[ref]);assert.deepEqual(two.get('b'),[]);
 two.set('a',[]);
 const three=createCiteDrafts(disk);
 assert.deepEqual(three.get('a'),[]);
 assert.equal(three.named(['1'],'a')[0].label,ref.label);
 assert.equal(three.named(['2'],'a')[0].label,'참조 자료')
});

test('lines of a file can be typed after its path',()=>{
 const typed='봐 줘 @src/a.rs#10-20',{query}=mentionAt(typed,typed.length);
 assert.deepEqual(citeQuery(query),{text:'src/a.rs',lines:{from:10,to:20}});
 assert.deepEqual(citeQuery('a.rs#L7').lines,{from:7,to:7});
 // Still typing, or no range at all: the path is searched as it is.
 for(const q of ['a.rs#','a.rs#1-','a.rs#9-2','a.rs#0'])assert.deepEqual(citeQuery(q),{text:'a.rs',lines:null},q);
 assert.deepEqual(citeQuery('C#문서'),{text:'C#문서',lines:null});
 assert.deepEqual(citeQuery(''),{text:'',lines:null})
});

test('a first request keeps its references under the id its conversation will have',()=>{
 const disk=store();let n=0;
 const ids=()=>createStartIds(disk,'ids',()=>'id'+ ++n),one=ids();
 const front=one.of('mac/front','codex');
 assert.notEqual(one.of('mac/api','codex'),front);
 // There and back again, also after a restart.
 assert.equal(ids().of('mac/front','claude'),front);
 // Once one agent may have made it, another one starts its own.
 one.tried('mac/front','codex');
 assert.equal(ids().of('mac/front','codex'),front);
 const other=ids().of('mac/front','claude');assert.notEqual(other,front);
 assert.notEqual(ids().of('mac/front','claude',id=>id===other),other,'one in use is not used twice');
 const last=ids();last.drop('mac/api');assert.equal(last.of('mac/api'),'id'+n);
 for(const raw of ['{','{}','null','[1,{"at":1}]'])assert.equal(createStartIds(store({ids:raw}),'ids',()=>'x').of('a'),'x')
});

test('references move into the conversation that was made, once and by name',()=>{
 const disk=store(),d=createCiteDrafts(disk),a=citeRef(made('1'),'@new:k'),b=citeRef(made('2'),'p/r/1');
 d.set('@new',[a]);d.set('p/r/1',[b]);
 d.move('@new','p/r/1');d.move('@new','p/r/1');
 const next=createCiteDrafts(disk);
 assert.deepEqual(next.get('@new'),[]);
 assert.deepEqual(next.get('p/r/1').map(x=>[x.cite,x.session]),[['2','p/r/1'],['1','p/r/1']])
});

test('selected text gives the lines it touches',()=>{
 assert.deepEqual(citeLines('a\nb\n','c\nd'),{from:3,to:4});
 assert.deepEqual(citeLines('','a\n'),{from:1,to:1});
 // From the end of a line, and to the start of the next one.
 assert.deepEqual(citeLines('a','\nb\n'),{from:2,to:2});
 assert.deepEqual(citeLines('a\nb','b\nc'),{from:2,to:3});
 assert.equal(citeLines('a','\n '),null)
});

test('unreadable storage starts empty',()=>{
 for(const raw of ['{','[]','null','{"drafts":{"a":[{"x":1}]}}'])
  assert.deepEqual(createCiteDrafts(store({'skiff-cites-v1':raw})).get('a'),[])
});

test('pictures and references are counted and sent apart',()=>{
 const scope={agentOn:()=>true};
 const source=fs.readFileSync(__dirname+'/live-queue.js','utf8');
 vm.runInNewContext(source+'\n;Object.assign(globalThis,{turnText,citedCount})',scope);
 const s={uid:'s',localId:'r',draft:''},shot={browserImage:'i',session:'s',repo:'r'},cite={cite:'c',session:'s'};
 const shots=Array(4).fill(shot),cites=Array(12).fill(cite);
 assert.ok(scope.validTurnRefs(s,[...shots,...cites]));
 assert.ok(!scope.validTurnRefs(s,[...shots,shot]));
 assert.ok(!scope.validTurnRefs(s,[...cites,cite]));
 assert.ok(!scope.validTurnRefs(s,[{...cite,session:'other'}]));
 assert.deepEqual(plain(scope.imagePayload([cite,shot])),{browserImages:['i'],browserRepo:'r',cites:['c']});
 assert.deepEqual(plain(scope.imagePayload([])),{});
 // A picture alone is a message. A reference alone asks for nothing.
 assert.equal(scope.turnText({...s,refs:[cite]}),'');
 assert.ok(scope.turnText({...s,refs:[shot]}));
 assert.equal(scope.citedCount({refs:[shot,cite]}),1);assert.equal(scope.citedCount({picked:3}),3)
});
