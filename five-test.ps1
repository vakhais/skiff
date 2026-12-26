# Live Windows test. Run in a fresh PowerShell. Uses all three subscriptions.
# Main 1 (Codex) + workers 5 on one temporary repository: one worker fails,
# one is stopped, the merge is held, then the team resumes and merges once.
$ErrorActionPreference='Stop'
if($env:SKIFF_INTERRUPT_TEST -or $env:SKIFF_EXIT_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST -or $env:SKIFF_LIVE_TEST -or $env:SKIFF_PARTIAL_TEST -or $env:SKIFF_TREE_TEST){throw 'Use a fresh PowerShell without other test flags'}
$previous=@{}
foreach($key in 'SKIFF_RESTART_TEST','SKIFF_FIVE_TEST','SKIFF_REAL_PROVIDERS','SKIFF_TEST_PHASE','WEBVIEW2_USER_DATA_FOLDER','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR','Path'){
    $previous[$key]=[Environment]::GetEnvironmentVariable($key)
}
Push-Location $PSScriptRoot
# On macOS run it through ./mac-gui.sh so agy can read its Keychain sign-in.
$win=$IsWindows -or $PSVersionTable.PSEdition -eq 'Desktop'
$cache=if($win){Join-Path $env:LOCALAPPDATA SkiffBuild}else{''}
if($win -and (Test-Path -LiteralPath "$cache\cargo\bin\cargo.exe")){
    $env:CARGO_HOME="$cache\cargo"
    $env:RUSTUP_HOME="$cache\rustup"
    $env:CARGO_TARGET_DIR="$cache\target"
    $env:Path="$cache\cargo\bin;$cache\mingw64\bin;$env:Path"
}
$target=if($env:CARGO_TARGET_DIR){$env:CARGO_TARGET_DIR}else{Join-Path $PSScriptRoot 'src-tauri/target'}
$env:SKIFF_RESTART_TEST=[guid]::NewGuid().ToString()
$env:SKIFF_FIVE_TEST='1'
$env:SKIFF_REAL_PROVIDERS='1'
$env:SKIFF_TEST_PHASE='1'
$temp=Get-Item -LiteralPath ([IO.Path]::GetTempPath())
$base=New-Item -ItemType Directory -Path (Join-Path $temp.FullName "skiff-restart-$env:SKIFF_RESTART_TEST")
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $base 'webview'
$proc=$null
try{
    $dir=New-Item -ItemType Directory -Path (Join-Path $base 'five')
    [IO.File]::WriteAllText((Join-Path $dir 'README.md'),"five worker fixture`n")
    git -C $dir init -q -b main
    git -C $dir add README.md
    git -C $dir -c user.name=Skiff -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm initial
    if($LASTEXITCODE){throw 'fixture init'}
    $initial=git -C $dir rev-parse HEAD
    # The registry keeps canonical paths: \\?\ on Windows, /private/var for macOS temp folders.
    $path=if($win){'\\?\'+$dir.FullName}else{(realpath $dir.FullName)}
    $projects=@{([guid]::NewGuid().ToString())=@{path=$path;level=4}}
    [IO.File]::WriteAllText((Join-Path $base 'registry.json'),(@{version=2;projects=$projects}|ConvertTo-Json -Depth 5))
    node prototype/bundle.cjs --smoke
    if($LASTEXITCODE){throw 'bundle failed'}
    cargo build --offline --locked --manifest-path src-tauri/Cargo.toml --features smoke
    if($LASTEXITCODE){throw 'build failed'}
    $log=Join-Path $base 'five.log'
    $hide=if($win){@{WindowStyle='Hidden'}}else{@{}}
    $proc=Start-Process -FilePath (Join-Path $target "debug/$(if($win){'skiff.exe'}else{'skiff'})") -PassThru @hide -RedirectStandardOutput $log
    Write-Output "PID $($proc.Id) fixture $env:SKIFF_RESTART_TEST"
    if(!$proc.WaitForExit(900000)){throw 'timeout'}
    Get-Content $log
    if($proc.ExitCode -or !(Select-String -LiteralPath $log -Pattern '^SKIFF "passed"$')){throw 'five worker test failed'}
    $files='w1','w2','w3','w4','w5' | Where-Object { (Get-Content (Join-Path $dir "$_.txt") -Raw -ErrorAction SilentlyContinue).Trim() -ne $_ }
    if($files){throw "missing on main: $($files -join ',')"}
    if((git -C $dir rev-parse HEAD) -eq $initial -or (git -C $dir status --porcelain) -or @(git -C $dir worktree list).Count -ne 1){throw 'final repository state'}
    if(Get-ChildItem -LiteralPath (Join-Path $base 'worktrees') -Filter *.json -ErrorAction SilentlyContinue){throw 'integration record left'}
    Write-Output 'Five worker test passed'
}finally{
    if($proc -and !$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
    node prototype/bundle.cjs
    foreach($key in $previous.Keys){[Environment]::SetEnvironmentVariable($key,$previous[$key])}
    Pop-Location
    if($base.Parent.FullName.TrimEnd('/','\') -eq $temp.FullName.TrimEnd('/','\') -and !(Get-Item -LiteralPath $base.FullName).LinkType){
        Start-Sleep -Seconds 3
        Remove-Item -LiteralPath $base.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
}
