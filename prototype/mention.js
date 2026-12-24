'use strict';
// A trigger is plain text, not a reference. Only choosing an item can turn it
// into one. Keep this part synchronous and independent of the catalog source.
function mentionAt(value,start,end=start){
 if(!Number.isInteger(start)||start!==end||start<1||start>value.length)return null;
 const from=value.lastIndexOf('@',start-1);
 if(from<0||start-from>257||from>0&&!/[\s([{"'（【「『“‘]/u.test(value[from-1]))return null;
 const query=value.slice(from+1,start);
 if(/[\s@,;:!?()[\]{}<>\\\x60"'，。！？、]/u.test(query))return null;
 // Markdown fences may open on much earlier lines. For an incomplete
 // inline span, stay in code while the author is still typing on that line.
 const rows=value.slice(0,from).split('\n');
 let fence='';
 for(let i=0;i<rows.length;i++){
  const line=rows[i].replace(/^(?: {0,3}>[ \t]?)+/,'');
  const mark=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
  if(fence){
   if(i===rows.length-1)return null;
   if(mark&&mark[1][0]===fence[0]&&mark[1].length>=fence.length&&!mark[2].trim())fence='';
   continue
  }
  if(mark){
   if(i===rows.length-1)return null;
   fence=mark[1];continue
  }
  if(i!==rows.length-1)continue;
  if(/^( {4}|\t)/.test(line))return null;
  let ticks=0;
  for(const m of line.matchAll(/(\\*)(\x60+)/g)){
   const n=m[2].length-(ticks?0:m[1].length%2);
   if(!ticks)ticks=n;
   else if(n===ticks)ticks=0
  }
  if(ticks)return null
 }
 return fence?null:{from,to:start,query}
}
function mentionAnchor(field,owner,explicit=false){
 if(!field||field.disabled||field.readOnly||owner==null)return null;
 const {value,selectionStart:start,selectionEnd:end}=field;
 const range=mentionAt(value,start,end);
 if(!range&&!explicit)return null;
 // A button that opens the picker must not eat a selection or nearby text.
 return {field,owner,value,start,end,...(range||{from:start,to:start,query:''})}
}
function mentionCurrent(a,field,owner){
 return !!a&&a.field===field&&a.owner===owner&&field.isConnected!==false&&
  !field.disabled&&!field.readOnly&&field.value===a.value&&field.selectionStart===a.start&&field.selectionEnd===a.end
}
function mentionDraft(a,field,owner){
 if(!mentionCurrent(a,field,owner))return null;
 return a.value.slice(0,a.from)+a.value.slice(a.to)
}
if(typeof module!=='undefined'&&module.exports)module.exports={mentionAt,mentionAnchor,mentionCurrent,mentionDraft};
