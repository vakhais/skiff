'use strict';
const assert=require('node:assert/strict');
const {analyze}=require('./report.cjs');
const header='ms,id,parent,name,privateBytes,workingSet,cpuSeconds';
const n=1048576;
const row=(ms,id,parent,name,m,cpu)=>[ms,id,parent,name,m*n,m*n*2,cpu].map(v=>'"'+v+'"').join(',');
const csv=(...lines)=>[header,...lines].join('\r\n');
const log=csv(
 row(5,2,1,'conhost',50,2),row(5,3,1,'skiff',4,0),
 row(8,3,1,'skiff',4,1),row(8,4,3,'skiffd',2,0.1),row(8,5,4,'skiffd',1,0.2),
 row(12,3,1,'skiff',3,1.5),row(12,4,3,'skiffd',1,0.3),row(12,7,4,'claude',10,'0,125'),
 '"16","7","4","claude","","",""',
 row(21,7,3,'git',1,0.02)
);
const first=analyze(log,'');
const group=name=>first.summary.breakdown.find(g=>g.name===name);
assert.equal(first.summary.privateMiB,14);
assert.equal(first.summary.workingSetMiB,28);
assert.equal(first.summary.incomplete,1);
assert.equal(first.summary.sixCliMiB,null);
assert.equal(first.processes.length,5);
assert.equal(group('Skiff').privateMiB,4);
assert.equal(group('Skiff').atPeakMiB,3);
assert.equal(group('watcher').cpu,0.2);
assert.equal(group('Claude Code').cpu,0.13);
assert.equal(group('other').processes,1);
const multi=analyze(log+'\r\n'+row(28,8,1,'skiff',42,0),'PROFILE {"ms":16}\nCHECK {"stage":"follow"}');
assert.equal(multi.summary.privateMiB,14);
assert.equal(multi.summary.followMiB,42);
assert.deepEqual(multi.summary.team,{ms:16});
const idle=analyze(csv(row(1,3,1,'skiff',6,1),row(5000,3,1,'skiff',4,2),row(10000,3,1,'skiff',3,3)),
 'CHECK {"stage":"idle-start","ms":10}\nCHECK {"stage":"idle-end","ms":12000}');
assert.equal(idle.summary.idle.measuredSeconds,5);
assert.equal(idle.summary.idle.cpuSeconds,1);
assert.equal(idle.summary.idle.privateEnd,3);
assert.throws(()=>analyze(csv('1,2,3'),''),/Truncated/);
console.log('Process report checks passed');
