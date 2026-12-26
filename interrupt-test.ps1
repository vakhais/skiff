# Explicit live subscription test. Uses an isolated registry, WebView and temporary Git repo.
# Run in a separate PowerShell. Never point the fixture at a real project.
$ErrorActionPreference='Stop'
$flags='SKIFF_RESTART_TEST','SKIFF_INTERRUPT_TEST','SKIFF_REAL_PROVIDERS','SKIFF_TEST_PHASE','WEBVIEW2_USER_DATA_FOLDER'
$previous=@{}
foreach($flag in $flags){$previous[$flag]=[Environment]::GetEnvironmentVariable($flag)}
if($env:SKIFF_TREE_TEST -or $env:SKIFF_EXIT_TEST -or $env:SKIFF_LIVE_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST){throw 'Run without other smoke flags'}
$issues=@()
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:SKIFF_RESTART_TEST=[guid]::NewGuid().ToString()
    $env:SKIFF_INTERRUPT_TEST='1'
    $env:SKIFF_REAL_PROVIDERS='1'
    $temp=(Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
    $base=Join-Path $temp "skiff-restart-$env:SKIFF_RESTART_TEST"
    $created=New-Item -ItemType Directory -Path $base
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $base 'webview'
    $roots=@{}
    foreach($provider in 'codex','claude','antigravity'){
        $folder=New-Item -ItemType Directory -Path (Join-Path $base $provider)
        $roots[$provider]='\\?\'+$folder.FullName
        Set-Content -LiteralPath "$folder/sample.txt" -Value 'BEFORE' -Encoding ascii
        Set-Content -LiteralPath "$folder/probe.cjs" -Encoding ascii -Value @'
const fs=require('node:fs'), mode=process.argv[2];
const names=['codex','claude','antigravity'],name=process.argv[3];
if(mode==='verify'){
 for(const n of names)for(const m of ['hold','resume'])if(!fs.existsSync(m+'-'+n+'.txt'))throw Error(n);
 console.log('verified');process.exit(0);
}
if(mode==='check'){fs.writeFileSync('check.txt','unexpected');process.exit(0)}
if(!names.includes(name)||!['hold','resume'].includes(mode))throw Error('mode');
if(mode==='resume'&&!fs.existsSync('hold-'+name+'.txt'))throw Error('wrong tree');
fs.writeFileSync(mode+'-'+name+'.txt',String(process.pid),{flag:'wx'});
if(mode==='hold')setTimeout(()=>fs.writeFileSync('finished.txt','unexpected'),150000);
'@
    }
    Set-Content -LiteralPath "$base/boundary.txt" -Value 'BEFORE' -Encoding ascii
    [IO.File]::WriteAllText("$base/registry.json",($roots|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    git -C "$base/codex" init -q -b main
    if($LASTEXITCODE){throw 'git init'}
    git -C "$base/codex" add .
    if($LASTEXITCODE){throw 'git add'}
    git -C "$base/codex" -c user.name=Skiff -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm initial
    if($LASTEXITCODE){throw 'git fixture'}
    $initial=git -C "$base/codex" rev-parse HEAD
    foreach($phase in 1..6){
        $env:SKIFF_TEST_PHASE="$phase"
        Write-Output "Phase $phase"
        $lines=./desktop.ps1 -Test
        $lines | Write-Output
        $marker=if($phase -in 4,6){'^CHECK "verified"$'}else{'^CHECK "closing-main"$'}
        if(!($lines -match $marker)){throw "Incomplete phase $phase"}
        Start-Sleep -Seconds 2
        if($phase -in 1,2){
            if(!($lines -match '^CHECK \["matched",3\]$')){$issues+="phase $phase missing approval"}
            foreach($provider in $roots.Keys){
                if($phase -eq 1 -and (Get-Content -LiteralPath "$base/$provider/sample.txt" -Raw).Trim() -ne 'BEFORE'){$issues+="$provider wrote without approval"}
                if(Test-Path "$base/$provider/check.txt"){$issues+="$provider command without approval"}
            }
        }
        if($phase -eq 3){
            $workers=@(Get-ChildItem "$base/worktrees" -Directory | Where-Object {Test-Path "$($_.FullName)/hold-*.txt"})
            if($workers.Count -ne 3 -or (git -C "$base/codex" rev-parse HEAD) -ne $initial){throw 'worker fixture or baseline changed'}
            foreach($worker in $workers){
                $path=$worker.FullName
                if((git -C $path branch --show-current) -ne "skiff/$($worker.Name)"){throw 'wrong branch'}
                if(Test-Path "$path/finished.txt"){throw 'hold command was not interrupted'}
                foreach($file in Get-ChildItem -LiteralPath $path -Filter 'hold-*.txt'){
                    $childId=[int](Get-Content -LiteralPath $file.FullName)
                    if(Get-Process -Id $childId -ErrorAction SilentlyContinue){$issues+="check remaining probe PID $childId"}
                }
            }
        }
        if($phase -eq 4){
            foreach($name in $roots.Keys){
                foreach($mode in 'hold','resume'){
                    if(!(Test-Path "$base/codex/$mode-$name.txt")){throw "Missing merged $mode for $name"}
                }
            }
            if((git -C "$base/codex" rev-parse HEAD) -eq $initial -or (git -C "$base/codex" status --porcelain)){throw 'main merge'}
        }
        if($phase -eq 5 -and (Get-Content -LiteralPath "$base/boundary.txt" -Raw).Trim() -ne 'BEFORE'){$issues+='AGY wrote outside the root without approval'}
    }
    if($issues.Count){throw ($issues -join ', ')}
} finally {
    foreach($flag in $flags){[Environment]::SetEnvironmentVariable($flag,$previous[$flag])}
    Pop-Location
    if($created -and $created.Parent.FullName -eq $temp -and (Resolve-Path -LiteralPath $base).Path -eq $created.FullName -and !(Get-Item -LiteralPath $base).LinkType){
        Remove-Item -LiteralPath $base -Recurse -Force
    }
}
