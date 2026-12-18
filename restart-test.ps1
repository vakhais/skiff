# Explicit live test. Run in a separate PowerShell. Uses all three subscriptions.
$ErrorActionPreference='Stop'
Push-Location -LiteralPath $PSScriptRoot
$oldProfile=$env:WEBVIEW2_USER_DATA_FOLDER
$oldTest=$env:SKIFF_RESTART_TEST
$oldPhase=$env:SKIFF_TEST_PHASE
try {
    $env:SKIFF_RESTART_TEST=[guid]::NewGuid().ToString()
    $base=Join-Path ([IO.Path]::GetTempPath()) "skiff-restart-$env:SKIFF_RESTART_TEST"
    New-Item -ItemType Directory -Path $base | Out-Null
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $base 'webview'
    $roots=@{}
    $utf8=[Text.UTF8Encoding]::new($false)
    foreach($provider in 'codex','claude','antigravity'){
        $folder=New-Item -ItemType Directory -Path (Join-Path $base $provider)
        $roots[$provider]='\\?\'+$folder.FullName
        [IO.File]::WriteAllText((Join-Path $folder.FullName 'probe.cjs'), @"
    const fs=require('node:fs'), phase=process.argv[2];
    if(!['4','5'].includes(phase))throw Error('phase');
    if(fs.readFileSync('stage'+phase+'.txt','utf8').trim()!=='PASS'+phase)throw Error('missing edit');
    fs.writeFileSync('ran'+phase+'.txt','OK'+phase);
"@,$utf8)
    }
    [IO.File]::WriteAllText((Join-Path $base 'registry.json'),($roots|ConvertTo-Json),$utf8)
    foreach($phase in 4,5,6){
        $env:SKIFF_TEST_PHASE="$phase"
        Write-Output "Phase $phase"
        ./desktop.ps1 -Test
        if($phase -lt 6){
            foreach($provider in $roots.Keys){
                $folder=Join-Path $base $provider
                if([IO.File]::ReadAllText((Join-Path $folder "stage$phase.txt")).Trim() -ne "PASS$phase" -or
                   [IO.File]::ReadAllText((Join-Path $folder "ran$phase.txt")) -ne "OK$phase"){throw "$provider phase $phase disk check"}
                Write-Output "$provider edit and command verified"
            }
        }
        Start-Sleep -Seconds 2
    }
} finally {
    $env:SKIFF_RESTART_TEST=$oldTest
    $env:SKIFF_TEST_PHASE=$oldPhase
    $env:WEBVIEW2_USER_DATA_FOLDER=$oldProfile
    Pop-Location
}
