# Live Windows test. Run in a fresh PowerShell. Uses all three subscriptions.
# -Point advance: kill after the first repository fast-forward.
# -Point finish: kill after the first repository's final merge and cleanup returned.
param([ValidateSet('advance','finish')][string]$Point='advance')
$ErrorActionPreference='Stop'
if($env:SKIFF_INTERRUPT_TEST -or $env:SKIFF_EXIT_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST -or $env:SKIFF_LIVE_TEST){throw 'Use a fresh PowerShell without other test flags'}
$previous=@{}
foreach($key in 'SKIFF_RESTART_TEST','SKIFF_TREE_TEST','SKIFF_REAL_PROVIDERS','SKIFF_PARTIAL_TEST','SKIFF_PARTIAL_POINT','SKIFF_MULTI_TEST','SKIFF_TEST_PHASE','WEBVIEW2_USER_DATA_FOLDER','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR','Path'){
    $previous[$key]=[Environment]::GetEnvironmentVariable($key)
}
Push-Location $PSScriptRoot
$cache=Join-Path $env:LOCALAPPDATA SkiffBuild
if(Test-Path -LiteralPath "$cache\cargo\bin\cargo.exe"){
    $env:CARGO_HOME="$cache\cargo"
    $env:RUSTUP_HOME="$cache\rustup"
    $env:CARGO_TARGET_DIR="$cache\target"
    $env:Path="$cache\cargo\bin;$cache\mingw64\bin;$env:Path"
}
$target=if($env:CARGO_TARGET_DIR){$env:CARGO_TARGET_DIR}else{"$PSScriptRoot\src-tauri\target"}
$env:SKIFF_RESTART_TEST=[guid]::NewGuid().ToString()
$env:SKIFF_TREE_TEST=$env:SKIFF_RESTART_TEST
$env:SKIFF_PARTIAL_TEST='1'
$env:SKIFF_REAL_PROVIDERS='1'
$env:SKIFF_PARTIAL_POINT=$Point
$env:SKIFF_MULTI_TEST='1'
$temp=Get-Item -LiteralPath ([IO.Path]::GetTempPath())
$base=New-Item -ItemType Directory -Path (Join-Path $temp.FullName "skiff-restart-$env:SKIFF_RESTART_TEST")
$env:WEBVIEW2_USER_DATA_FOLDER="$base\webview"
$proc=$null
function Read-TestHead($dir){
    $hash=git -C $dir rev-parse HEAD
    if($LASTEXITCODE){throw 'missing HEAD'}
    return $hash
}
try{
    $projects=@{}
    $probe=[regex]::Match((Get-Content src-tauri/src/project/team.rs -Raw),'(?s)const PROBE: &str = r#"(.*?)"#;').Groups[1].Value
    if(!$probe){throw 'probe missing'}
    foreach($name in 'web-client','api-server'){
        $dir=New-Item -ItemType Directory -Path "$base\$name"
        $projects[[guid]::NewGuid().ToString()]=@{path='\\?\'+$dir.FullName;level=4}
        [IO.File]::WriteAllText("$dir\probe.js",$probe)
        git -C $dir init -q -b main
        git -C $dir add probe.js
        git -C $dir -c user.name=Skiff -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm initial
        if($LASTEXITCODE){throw 'fixture init'}
    }
    [IO.File]::WriteAllText("$base\registry.json",(@{version=2;projects=$projects}|ConvertTo-Json -Depth 5))
    $web="$base\web-client";$api="$base\api-server"
    $w0=Read-TestHead $web;$a0=Read-TestHead $api
    node prototype/bundle.cjs --smoke
    if($LASTEXITCODE){throw 'bundle failed'}
    cargo build --offline --locked --manifest-path src-tauri/Cargo.toml --features smoke
    if($LASTEXITCODE){throw 'build failed'}
    foreach($phase in 1,2){
        $env:SKIFF_TEST_PHASE="$phase"
        $log="$base\phase-$phase.log"
        $proc=Start-Process -FilePath "$target\debug\skiff.exe" -PassThru -WindowStyle Hidden -RedirectStandardOutput $log
        Write-Output "Phase $phase PID $($proc.Id) fixture $env:SKIFF_RESTART_TEST"
        if($phase -eq 1){
            for($i=0;$i -lt 1800 -and !$proc.HasExited;$i++){
                if(Select-String -LiteralPath $log -Pattern "^CHECK `"$(@{advance='first-advanced';finish='first-finished'}[$Point])`"$"){break}
                Start-Sleep -Milliseconds 200
            }
            if($proc.HasExited -or $i -eq 1800){Get-Content $log;throw 'checkpoint absent'}
            $w1=Read-TestHead $web;$a1=Read-TestHead $api
            if($Point -eq 'advance'){
                if($w1 -eq $w0 -or $a1 -ne $a0 -or !(Test-Path "$web\page.txt") -or (Test-Path "$api\route.txt")){throw 'not partial'}
            }elseif($w1 -eq $w0 -or $a1 -eq $a0 -or @(git -C $web worktree list).Count -ne 1 -or @(git -C $api worktree list).Count -eq 1){throw 'not after first finish'}
            $proc.Kill()
            if(!$proc.WaitForExit(10000)){throw 'still alive'}
            Write-Output "Forced stop exit=$($proc.ExitCode) point=$Point web=$w1 api=$a1"
            Start-Sleep -Seconds 3
        }else{
            if(!$proc.WaitForExit(360000)){throw 'resume timeout'}
            Get-Content $log
            if($proc.ExitCode -or !(Select-String -LiteralPath $log -Pattern '^SKIFF "passed"$')){throw 'resume failed'}
            if((Read-TestHead $web) -ne $w1 -or (Read-TestHead $api) -eq $a0 -or (Get-Content "$api\route.txt" -Raw).Trim() -ne 'route'){throw 'final mismatch'}
            if($Point -eq 'finish' -and (Read-TestHead $api) -ne $a1){throw 'api merged twice'}
            if(Get-ChildItem -LiteralPath "$base\worktrees" -Filter *.json -ErrorAction SilentlyContinue){throw 'integration record left'}
            foreach($dir in $web,$api){
                if((git -C $dir status --porcelain) -or @(git -C $dir worktree list).Count -ne 1){throw 'cleanup failed'}
            }
            Write-Output "Partial merge recovery passed ($Point)"
        }
    }
}finally{
    if($proc -and !$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
    node prototype/bundle.cjs
    foreach($key in $previous.Keys){[Environment]::SetEnvironmentVariable($key,$previous[$key])}
    Pop-Location
    if($base.Parent.FullName -eq $temp.FullName -and (Resolve-Path -LiteralPath $base.FullName).Path -eq $base.FullName -and !(Get-Item -LiteralPath $base.FullName).LinkType){
        Start-Sleep -Seconds 2
        Remove-Item -LiteralPath $base.FullName -Recurse -Force
    }
}
