'use strict';
// Build a portable offline HTML from the same source used by index.html.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const read = name => fs.readFileSync(path.join(__dirname, name),'utf8').replace(/\r\n/g,'\n');
const scripts = [];
const html = read('index.html')
  .replace('<link rel="stylesheet" href="vendor/xterm.css">',()=>'<style>'+read('vendor/xterm.css')+'</style>')
  .replace('</body>',process.argv.includes('--smoke')?'<script src="native-smoke.js"></script></body>':'</body>')
  .replace('href="marks/skiff.svg"', () => 'href="data:image/svg+xml;base64,' + Buffer.from(read('marks/skiff.svg')).toString('base64') + '"')
  .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + read('style.css')
    .replace(/url\("(marks\/[a-z-]+\.svg)"\)/g, (_,file) => 'url("data:image/svg+xml;base64,' + Buffer.from(read(file)).toString('base64') + '")')
    .replace(/url\("(fonts\/[A-Za-z-]+\.woff2)"\)/g, (_,file) => 'url("data:font/woff2;base64,' + fs.readFileSync(path.join(__dirname,file)).toString('base64') + '")')
    .replace('url("aurora.svg")', () => 'url("data:image/svg+xml;base64,' + Buffer.from(read('aurora.svg')).toString('base64') + '")') + '</style>')
  .replace(/<script src="([^"]+)"><\/script>/g, (_,file) => {
    let code = read(file);
    if(process.argv.includes('--smoke')){
      if(file==='live-terminal.js'&&process.env.SKIFF_TOOLS_TEST==='1')code=code.replace('||document.hidden','').replace('return {available,choose','return {viewers,available,choose');
      code=code.replace('skiff-demo-v1','skiff-smoke-v2');
      // Reset only the smoke fixture, once in the parent before data.js loads.
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST)code=read('restart-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_DAEMON_TEST)code=process.env.SKIFF_REMOTE_TEST?read('session-smoke.js')+'\n'+read('resume-smoke.js')+'\n'+read('remote-smoke.js'):read('daemon-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_FIVE_TEST==='1')code=read('five-smoke.js');
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_CHAIN_TEST==='1'){
        if(file==='native-smoke.js')code=read('chain-smoke.js');
        if(file==='client.js')code=code.replace('function command(kind,args){','function command(kind,args){window.measurePrompt?.(kind,args);');
      }
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_MULTI_HOST_TEST==='1')code=read('multi-host-smoke.js');
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_PARTIAL_TEST==='1'){
        const finish=process.env.SKIFF_PARTIAL_POINT==='finish';
        if(file==='native-smoke.js')code=read('partial-smoke.js').replace("const point='advance'","const point='"+(finish?'finish':'advance')+"'");
        if(file==='team.js'){
          // The legacy recovery fixture injects its crash into the window-owned path.
          code=code.replace('if(!resuming&&team.isolated&&groups.length>1){','if(false){');
          const point="lane.batch.applied=await git(lane,'advance');";
          const done="await mergeReport(lane,await git(lane,'finish'))";
          if(!code.includes(point)||!code.includes(done))throw Error('Missing partial merge checkpoint');
          code=code.replace(point,point+'await window.afterAdvance(lane.batch.id);')
            .replace(done,"{const finished=await git(lane,'finish');await window.afterFinish(lane.batch.id);await mergeReport(lane,finished)}");
        }
      }
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_INTERRUPT_TEST==='1'){
        if(file==='native-smoke.js')code=read('interrupt-smoke.js');
        if(file==='codex.js')code=code.replace('const onEvent=e=>{','const onEvent=e=>{window.measureTurn?.(s,e);');
      }
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_BOT_TEST==='1')code=read('bot-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_EFFORT_TEST==='1')code=read('effort-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_EXIT_TEST==='1')code=read('exit-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_EXIT_TEST==='1'&&process.env.SKIFF_EXIT_STALL==='1')code=code.replace('const testView=true','const testView=false');
      if(file==='desktop.js'&&process.env.SKIFF_EXIT_STALL==='1'&&process.env.SKIFF_EXIT_TEST==='1'){
        const hook='await win.onCloseRequested(async e=>{';
        if(!code.includes(hook))throw Error('Missing close handler');
        code=code.replace(hook,hook+"if(!child){await api.event.emit('smoke-progress','close-stalled');await new Promise(()=>{})}");
      }
      if(file==='native-smoke.js'&&process.env.SKIFF_UI_BENCH==='1')code=read('ui-bench.js');
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_GIT_TEST==='1'){
        if(file==='native-smoke.js')code=['changes','hooks','git'].map(n=>read(n+'-smoke.js')).join('\n');
        // The SSH-launched WKWebView is occluded even in a visible fixture.
        // Keep the timers of Git and of the review running there. Git, IPC and files remain real.
        if(file==='git.js'&&process.platform==='darwin')code=code.replace('const pauseWatch=()=>document.hidden&&!desktop.gitOut;','const pauseWatch=()=>false;');
        if(file==='review.js'&&process.platform==='darwin')code=code.replace('!edit&&!document.hidden&&','!edit&&');
        // Only sample data in UI captures. Do not query account quotas.
        if(file==='app.js')code=code.replace('recoverCodex();loadProviders();','recoverCodex();');
      }
      if(process.env.SKIFF_RESTART_TEST&&[process.env.SKIFF_QUEUE_TEST,process.env.SKIFF_CREW_TEST,process.env.SKIFF_OLD_WINDOW_TEST].includes('1')){
        if(file==='native-smoke.js')code=read(process.env.SKIFF_QUEUE_TEST==='1'?'queue-smoke.js':process.env.SKIFF_CREW_TEST==='1'?'team-smoke.js':'old-window-smoke.js');
        if(file==='app.js')code=code.replace('recoverCodex();loadProviders();','recoverCodex();');
      }
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_CONVERSATION_TEST==='1')code=read('conversation-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_SESSION_RESUME_TEST==='1')code=read('session-resume-smoke.js');
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&[process.env.SKIFF_QUEUE_TEST,process.env.SKIFF_SESSION_RESUME_TEST].includes('1'))code=read('retry-smoke.js')+'\n'+code;
      if(file==='native-smoke.js'&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_LAB_TEST==='1')code=read('lab-smoke.js');
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_PEER_BROWSER_TEST==='1'){
        if(file==='native-smoke.js')code=read('peer-browser-smoke.js');
        // The isolated background test viewer can be hidden or locked on either OS.
        if(file==='peer-browser.js')code=code.replace('const hidden=()=>document.hidden;','const hidden=()=>false;');
        if(file==='app.js')code=code.replace('recoverCodex();loadProviders();','recoverCodex();');
      }
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_BROWSER_TEST==='1'){
        if(file==='native-smoke.js')code=read('browser-smoke.js');
        // Run the isolated test while the Mac screen is locked, like xterm.
        if(file==='browser.js'&&process.platform==='darwin')code=code.replace('||document.hidden','');
        if(file==='app.js')code=code.replace('recoverCodex();loadProviders();','recoverCodex();');
      }
      if(process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_TOOLS_TEST==='1'){
        if(file==='native-smoke.js')code=read('tools-smoke.js');
        if(file==='app.js')code=code.replace('recoverCodex();loadProviders();','recoverCodex();');
      }
      if(file==='native-smoke.js'&&process.env.SKIFF_SOAK_TEST==='1')code=read('soak-smoke.js');
      if(file==='data.js'&&!process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_EXIT_TEST!=='1')code=`'use strict';
      if(window.__TAURI__.window.getCurrentWindow().label==='main'){
        for(const k of Object.keys(localStorage)){
          if(k==='skiff-smoke-v2'||k.startsWith('skiff-smoke-v2.'))localStorage.removeItem(k)
        }
      }\n`+code;
      if(file==='native-smoke.js'&&process.env.SKIFF_TREE_TEST)code=process.env.SKIFF_MIXED_TEST==='1'?code.replace('const mixedTest=false','const mixedTest=true'):process.env.SKIFF_MULTI_TEST==='1'?code.replace('const multiTest=false','const multiTest=true').replace('const sequentialTest=false','const sequentialTest='+String(process.env.SKIFF_DEPENDENCY_TEST==='1')):process.env.SKIFF_WORKER_RESUME==='1'?code.replace('const resumeWorkers=false','const resumeWorkers=true'):code.replace('const treeTest=false','const treeTest=true');
      if(file==='native-smoke.js'&&process.env.SKIFF_TEAM_TEST==='1')code=code.replace('const teamTest=false','const teamTest=true');
      if(file==='native-smoke.js'&&process.env.SKIFF_AGENT_TEST==='1')code=code.replace('const agentTest=false','const agentTest=true');
      if(file==='native-smoke.js'&&process.env.SKIFF_LIVE_TEST==='1'){
        code=code.replace('const liveTest=false','const liveTest=true');
      }
    }
    if(file==='native-smoke.js'&&process.argv.includes('--smoke')&&process.env.SKIFF_UPDATE_TEST==='1')code=read('update-smoke.js');
    if(process.argv.includes('--smoke')&&process.env.SKIFF_RESTART_TEST&&process.env.SKIFF_ROUTE_TEST==='1'){
      if(file==='native-smoke.js')code=read('route-smoke.js');
      if(file==='browser.js')code=code.replace('return {openDevice,device,','return {probe:step=>native(current(),step),openDevice,device,');
    }
    if(file==='native-smoke.js')code='workspaceReady.then(()=>{\n'+code+'\n});';
    scripts.push("'sha256-" + createHash('sha256').update(code).digest('base64') + "'");
    return '<script>' + code + '</script>';
  })
  .replace("script-src 'self'", 'script-src ' + scripts.join(' '))
  .replace('</head>', () => '<!--\n' + read('vendor/LICENSE-xterm.txt')+'\n'+read('vendor/LICENSE-fit.txt')+'\n'+read('LICENSE-lucide.txt') + '\nLobe Icons 1.107.0\n' + read('marks/LICENSE.txt') + '\n' + read('LICENSE-markdown-it.txt') + '\n' + read('LICENSE-highlight.txt') + '\n' + read('fonts/LICENSE-pretendard.txt') + '\n' + read('fonts/LICENSE-jetbrains-mono.txt') + '\n-->\n</head>');
if(!process.argv.includes('--smoke'))fs.writeFileSync(path.join(__dirname,'..','Skiff.html'),html);
const dist=path.join(__dirname,'..','desktop-dist');
fs.mkdirSync(dist,{recursive:true});
fs.writeFileSync(path.join(dist,'index.html'),html.replace("connect-src 'none'","connect-src 'self' ipc: http://ipc.localhost"));
