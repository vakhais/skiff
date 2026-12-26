'use strict';
// The shipped scripts in one scope, as on the page, with stand-ins for the rest
// of it. A name that is neither given nor listed as `silent` fails as it would
// there, so a call of something that does not exist is not taken for done.
const noop=()=>undefined;
// Answers nothing but what is given.
const quiet=given=>new Proxy(given,{get:(t,k)=>k in t?t[k]:noop});
function page(source,given,silent=''){
 for(const name of silent.split(/\s+/).filter(Boolean))if(!(name in given))given[name]=noop;
 return Function('scope','with(scope){return (function(module){"use strict";'+source+'\n})()}')(given)
}
module.exports={quiet,page};
