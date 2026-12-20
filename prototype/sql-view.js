'use strict';
// Pure display and editing helpers. No SQL execution or authorization here.
const sqlView=(()=>{
 const engines={postgres:'PostgreSQL',mysql:'MySQL',mariadb:'MariaDB'};
 const keywords=['SELECT','FROM','WHERE','ORDER BY','GROUP BY','LIMIT','OFFSET','JOIN','LEFT JOIN','INNER JOIN','ON','AS','AND','OR','IS NULL','IS NOT NULL','IN','LIKE','DISTINCT','DESC','ASC','HAVING','COUNT(*)','SUM','AVG','MAX','MIN','WITH','CASE','WHEN','THEN','ELSE','END','COALESCE','UNION ALL'];
 const ident=(driver,value)=>{
  const q=driver==='postgres'?'"':'`';
  return q+value.replaceAll(q,q+q)+q
 };
 const fullName=(driver,t)=>ident(driver,t.schema)+'.'+ident(driver,t.name);
 function preview(driver,t){
  const names=t.columns.slice(0,64).map(c=>ident(driver,c.column));
  return 'SELECT '+names.join(', ')+'\nFROM '+fullName(driver,t)+'\nLIMIT 100;'
 }
 function tables(rows){
  const groups=new Map();
  for(const [schema,name,column,type] of rows||[]){
   const id=JSON.stringify([schema,name]);
   if(!groups.has(id))groups.set(id,{id,schema,name,columns:[]});
   groups.get(id).columns.push({column,type})
  }
  return [...groups.values()]
 }
 const matches=(value,term)=>String(value??'NULL').toLowerCase().includes(term.toLowerCase());
 const collate=new Intl.Collator('ko',{numeric:true,sensitivity:'base'});
 function compare(a,b){
  const numeric=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  if(numeric.test(a)&&numeric.test(b)){
   const delta=Number(a)-Number(b);
   if(delta)return delta
  }
  return collate.compare(a,b)
 }
 function indices(rows,term='',sort){
  const ids=rows.map((_,i)=>i).filter(i=>!term||rows[i].some(c=>matches(c,term)));
  if(sort)ids.sort((i,j)=>{
   const a=rows[i][sort.col],b=rows[j][sort.col];
   if(a===null||b===null)return (a===null)-(b===null);
   return sort.direction*compare(a,b)
  });
  return ids
 }
 const tsv=cells=>cells.map(x=>x===null?'NULL':/[\t\n\r"]/.test(x)?'"'+x.replaceAll('"','""')+'"':x).join('\t');
 function complete(driver,groups,before,manual=false){
  const token=before.match(/[\p{L}\p{N}_$]*$/u)?.[0]||'',prefix=before.slice(0,before.length-token.length);
  if(!manual&&token.length<2&&!prefix.endsWith('.'))return [];
  const rel=/\b(?:FROM|JOIN)\s+(?:(?:"[^"]+"|`[^`]+`|[\w$]+)\.)?$/i.test(prefix);
  const qualifier=prefix.match(/(?:"([^"]+)"|`([^`]+)`|([\p{L}\p{N}_$]+))\.$/u)?.slice(1).find(Boolean);
  const suggestions=[],seen=new Set(),lower=token.toLowerCase();
  function add(name,text,detail){
   if(suggestions.length===8||seen.has(text)||!name.toLowerCase().startsWith(lower)||(!manual&&text===token))return;
   suggestions.push({text,detail,start:prefix.length});seen.add(text)
  }
  if(!rel&&!qualifier)for(const word of keywords)add(word,word,'SQL');
  if(!qualifier||rel)for(const t of groups){
   if(!qualifier||t.schema===qualifier)add(t.name,qualifier?ident(driver,t.name):fullName(driver,t),t.schema)
  }
  if(!rel){
   const scoped=qualifier&&groups.filter(t=>t.name===qualifier);
   for(const t of scoped?.length?scoped:groups){
    for(const c of t.columns)add(c.column,ident(driver,c.column),t.name);
    if(suggestions.length===8)break
   }
  }
  return suggestions
 }
 return {engines,ident,preview,tables,indices,tsv,matches,complete}
})();
if(typeof module==='object'&&module.exports)module.exports=sqlView;
