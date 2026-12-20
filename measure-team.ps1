# Windows only. Team uses three CLI subscriptions. Soak uses synthetic messages.
# Use a fresh PowerShell. Run one native build at a time.
param([string]$OutputDirectory,[ValidateSet('Team','Soak','Load')][string]$Scenario='Team',[switch]$FollowUp)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows process counters required' }
if (Get-ChildItem Env: | Where-Object { $_.Name -match '^SKIFF_.*TEST$' }) { throw 'Start with a clean test environment' }
# Scoped to this PowerShell thread. No display request or power plan change.
if (-not ('SkiffMetrics.Awake' -as [type])) {
    Add-Type -Namespace SkiffMetrics -Name Awake -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        public static extern uint SetThreadExecutionState(uint flags);
'@
}
$previousState = [SkiffMetrics.Awake]::SetThreadExecutionState(2147483649)
if (!$previousState) { Write-Warning 'The test may be interrupted by automatic sleep.' }
Push-Location $PSScriptRoot
$prior = @{}
foreach ($key in 'CARGO_HOME','CARGO_TARGET_DIR','RUSTUP_HOME','Path','SKIFF_CHAIN_TEST','SKIFF_SOAK_TEST','SKIFF_RESTART_TEST') {
    $prior[$key] = [Environment]::GetEnvironmentVariable($key)
}
try {
    $cache = Join-Path $env:LOCALAPPDATA 'SkiffBuild'
    if (Test-Path -LiteralPath "$cache\cargo\bin\cargo.exe") {
        $env:CARGO_HOME = "$cache\cargo"
        $env:RUSTUP_HOME = "$cache\rustup"
        $env:CARGO_TARGET_DIR = "$cache\target"
        $env:Path = "$cache\cargo\bin;$cache\mingw64\bin;$env:Path"
    }
    if ($Scenario -ne 'Team') {
        $env:SKIFF_SOAK_TEST = '1'
        $testArgs = @('tests/native/soak.cjs')
        if ($Scenario -eq 'Load') { $testArgs += '--load' }
    } else {
        $env:SKIFF_CHAIN_TEST = '1'
        $testArgs = @('chain-test.cjs','codex','--profile')
        if ($FollowUp) { $testArgs += '--follow' }
    }
    $env:SKIFF_RESTART_TEST = '1'
    try {
        node prototype/bundle.cjs --smoke
        if ($LASTEXITCODE) { throw 'Bundle failed' }
        cargo build --offline --locked --manifest-path src-tauri/Cargo.toml --features smoke
        if ($LASTEXITCODE) { throw 'Native build failed' }
    } finally { node prototype/bundle.cjs }
    if (!$OutputDirectory) { $OutputDirectory = Join-Path $env:TEMP ('skiff-metrics-' + [guid]::NewGuid()) }
    $out = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
    Write-Output "Telemetry directory $out"
    $seen = @{}
    $samples = [Collections.Generic.List[object]]::new()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $test = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList $testArgs -PassThru -WindowStyle Hidden -RedirectStandardOutput "$out\result.log" -RedirectStandardError "$out\error.log"
    $started = $test.StartTime
    $seen[$test.Id] = $started
    $end = $null
    do {
        # Preserve ancestry across samples even after a launcher exits. Collect
        # neither full command lines nor the contents of any agent session.
        $list = @(Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process' |
            Where-Object { $_.CreationDate -ge $started })
        # A recycled PID is not evidence that the old process or its children survived.
        foreach ($item in $list) {
            $id = [int]$item.ProcessId
            if ($seen.ContainsKey($id) -and $seen[$id] -lt $item.CreationDate) { $seen.Remove($id) }
        }
        $children = @{}
        do {
            $added = $false
            foreach ($item in $list) {
                $id = [int]$item.ProcessId
                if ($seen.ContainsKey([int]$item.ParentProcessId) -and !$children.ContainsKey($id) -and $item.CreationDate -ge $seen[[int]$item.ParentProcessId]) {
                    $children[$id] = [int]$item.ParentProcessId
                    $seen[$id] = $item.CreationDate
                    $added = $true
                }
            }
        } while ($added)
        $ms = $timer.ElapsedMilliseconds
        if ($children.Count) {
            foreach ($p in Get-Process -Id @($children.Keys) -ErrorAction SilentlyContinue) {
                $samples.Add([pscustomobject]@{ms=$ms;id=$p.Id;parent=$children[$p.Id];name=$p.ProcessName;privateBytes=$p.PrivateMemorySize64;workingSet=$p.WorkingSet64;cpuSeconds=$p.CPU})
            }
        }
        if ($test.HasExited -and !$end) { $end = $ms + 8000 }
        $delay = if ($Scenario -eq 'Soak' -and $ms -gt 20000 -and $ms -lt 1800000 -and !$end) { 15000 } else { 350 }
        Start-Sleep -Milliseconds $delay
    } until ($end -and $timer.ElapsedMilliseconds -ge $end)
    $samples | Export-Csv -LiteralPath "$out\samples.csv" -Encoding utf8
    Get-Content -LiteralPath "$out\result.log"
    $alive = @(Get-Process -Id @($seen.Keys) -ErrorAction SilentlyContinue |
        Where-Object { $_.StartTime -and [Math]::Abs(($_.StartTime - $seen[$_.Id]).TotalMilliseconds) -lt 1 })
    if ($alive.Count) { $alive | Select-Object Id,ProcessName; throw 'Review remaining test descendants' }
    Write-Output 'No sampled descendants left'
    if ($test.ExitCode) { Get-Content -LiteralPath "$out\error.log" -Tail 8; throw "$Scenario test failed" }
} finally {
    foreach ($key in $prior.Keys) { [Environment]::SetEnvironmentVariable($key,$prior[$key]) }
    if ($previousState) { [void][SkiffMetrics.Awake]::SetThreadExecutionState($previousState) }
    Pop-Location
}
