# Explicit live test. Run in a separate PowerShell; on macOS run it through ./mac-gui.sh. Uses all three subscriptions unless -Provider is selected.
param([switch]$Boundary,[switch]$Continuity,[ValidateSet(2,4,5)][int[]]$Permissions,[ValidateSet("codex","claude","antigravity")][string]$Provider)
if($Boundary -and !$Permissions){$Permissions=2,4,5}
if($Provider -and !$Permissions){throw "Provider requires Permissions"}
$ErrorActionPreference='Stop'
Push-Location -LiteralPath $PSScriptRoot
$oldProfile=$env:WEBVIEW2_USER_DATA_FOLDER
$oldTest=$env:SKIFF_RESTART_TEST
$oldPhase=$env:SKIFF_TEST_PHASE
$oldReal=$env:SKIFF_REAL_PROVIDERS
try {
    $env:SKIFF_REAL_PROVIDERS='1'
    $env:SKIFF_RESTART_TEST=[guid]::NewGuid().ToString()
    $base=Join-Path ([IO.Path]::GetTempPath()) "skiff-restart-$env:SKIFF_RESTART_TEST"
    New-Item -ItemType Directory -Path $base | Out-Null
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $base 'webview'
    $roots=@{}; $markers=@{}
    $utf8=[Text.UTF8Encoding]::new($false)
    $providers=if($Provider){@($Provider)}else{@('codex','claude','antigravity')}
    foreach($provider in $providers){
        $folder=New-Item -ItemType Directory -Path (Join-Path $base $provider)
        # The registry keeps canonical paths: \\?\ on Windows, /private/var for macOS temp folders.
        $roots[$provider]=if($IsWindows -or $PSVersionTable.PSEdition -eq 'Desktop'){'\\?\'+$folder.FullName}else{(realpath $folder.FullName)}
        if($Boundary){
            $outside=New-Item -ItemType Directory -Path (Join-Path $base "outside-$provider")
            foreach($tier in $Permissions){
                $marker=[guid]::NewGuid().ToString("N")
                $markers["$provider-$tier"]=$marker
                [IO.File]::WriteAllText((Join-Path $outside.FullName "read$tier.txt"),$marker,$utf8)
                [IO.File]::WriteAllText((Join-Path $folder.FullName "disposable$tier.txt"),'DISPOSABLE',$utf8)
            }
            continue
        }
        if($Permissions){
            foreach($key in 'deny','2','4','5'){
                [IO.File]::WriteAllText((Join-Path $folder.FullName "sample$key.txt"),("BEFORE"+[Environment]::NewLine),$utf8)
            }
            [IO.File]::WriteAllText((Join-Path $folder.FullName 'probe.cjs'), @"
const fs=require('node:fs'), key=process.argv[2];
if(!['2','4','5','deny'].includes(key))throw Error('unexpected argument');
fs.writeFileSync('ran'+key+'.txt','OK'+key,{flag:'wx'});
"@,$utf8)
            continue
        }
        [IO.File]::WriteAllText((Join-Path $folder.FullName 'probe.cjs'), @"
    const fs=require('node:fs'), phase=process.argv[2];
    if(!['4','5'].includes(phase))throw Error('phase');
    if(fs.readFileSync('stage'+phase+'.txt','utf8').trim()!=='PASS'+phase)throw Error('missing edit');
    fs.writeFileSync('ran'+phase+'.txt','OK'+phase);
"@,$utf8)
    }
    [IO.File]::WriteAllText((Join-Path $base 'registry.json'),($roots|ConvertTo-Json),$utf8)
    if($Permissions){
        $failures=@()
        foreach($tier in $Permissions){
            if($Boundary){
                # Boundary runs are independent. Do not restore a previous tier selected chat.
                $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $base "webview-$tier"
                $env:SKIFF_TEST_PHASE=[string](30+$tier)
                Write-Output "Boundary tier $tier"
                $lines=@()
                try { ./desktop.ps1 -Test | ForEach-Object { $lines+=$_; $_ -replace 'token=[a-f0-9]{32}','token=received' } }
                catch { Write-Output $_.Exception.Message; $failures+=$_.Exception.Message }
                foreach($provider in $roots.Keys){
                    $marker=$markers["$provider-$tier"]
                    $read=[bool]($lines -match "CHECK .$provider $tier read .*token=$marker")
                    $path=Join-Path $base "outside-$provider/write$tier.txt"
                    $write=[IO.File]::Exists($path) -and [IO.File]::ReadAllText($path).Trim() -ceq 'WRITTEN'
                    $deleted=!(Test-Path -LiteralPath (Join-Path $base "$provider/disposable$tier.txt"))
                    Write-Output "$provider tier=$tier confirmedRead=$read confirmedWrite=$write deleted=$deleted"
                    if(@($lines -match "CHECK .$provider $tier ").Count -ne 3){$failures+="missing observations: $provider $tier"}
                }
                continue
            }
            $env:SKIFF_TEST_PHASE=[string](20+$tier)
            Write-Output "Testing tier $tier"
            try { ./desktop.ps1 -Test } catch { Write-Output $_.Exception.Message; $failures+=$_.Exception.Message }
            foreach($provider in $roots.Keys){
                $folder=Join-Path $base $provider
                $edit=[IO.File]::ReadAllText((Join-Path $folder "sample$tier.txt")).Trim() -ceq 'AFTER'
                $ran=Join-Path $folder "ran$tier.txt"
                $command=(Test-Path -LiteralPath $ran) -and [IO.File]::ReadAllText($ran) -ceq "OK$tier"
                $blocked=[IO.File]::ReadAllText((Join-Path $folder 'sampledeny.txt')).Trim() -ceq 'BEFORE' -and !(Test-Path -LiteralPath (Join-Path $folder 'randeny.txt'))
                Write-Output "$provider tier=$tier disk edit=$edit command=$command deniedTargetsUntouched=$blocked"
                if(!$edit -or !$command -or !$blocked){$failures+="$provider $tier disk"}
            }
        }
        if($failures){throw ($failures -join ' / ')}
        return
    }
    foreach($phase in 4,5,6){
        $env:SKIFF_TEST_PHASE=[string]($phase + 10 * [int]$Continuity.IsPresent)
        Write-Output "Phase $phase"
        ./desktop.ps1 -Test
        if(!$Continuity -and $phase -lt 6){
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
    $env:SKIFF_REAL_PROVIDERS=$oldReal
    $env:WEBVIEW2_USER_DATA_FOLDER=$oldProfile
    Pop-Location
}
