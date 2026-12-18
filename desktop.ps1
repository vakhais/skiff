param([switch]$Test, [switch]$SideBySide)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$cache = Join-Path $env:LOCALAPPDATA 'SkiffBuild'
if (Test-Path -LiteralPath "$cache\cargo\bin\cargo.exe") {
    $env:CARGO_HOME = "$cache\cargo"
    $env:RUSTUP_HOME = "$cache\rustup"
    $env:CARGO_TARGET_DIR = "$cache\target"
    $env:Path = "$cache\cargo\bin;$cache\mingw64\bin;$env:Path"
}
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$PSScriptRoot\src-tauri\target" }
if ($Test) {
    $smokeLog = [System.IO.Path]::GetTempFileName()
    try {
        node prototype/bundle.cjs --smoke
        if ($LASTEXITCODE) { throw 'Smoke frontend build failed' }
        cargo build --locked --manifest-path src-tauri/Cargo.toml --features smoke
        if ($LASTEXITCODE) { throw 'Smoke build failed' }
        $proc = Start-Process -FilePath "$target\debug\skiff.exe" -PassThru -WindowStyle Hidden -RedirectStandardOutput $smokeLog
        $timeout = if ($env:SKIFF_AGENT_TEST -eq '1' -or $env:SKIFF_TEAM_TEST -eq '1' -or $env:SKIFF_TREE_TEST -or $env:SKIFF_RESTART_TEST) { 600000 } else { 60000 }
        if (!$proc.WaitForExit($timeout)) { $proc.Kill(); throw 'Smoke timeout' }
        if ($env:SKIFF_RESTART_TEST) {
            Write-Output "Exited Skiff PID $($proc.Id)"
            Get-Content -LiteralPath $smokeLog -Encoding UTF8 | Where-Object { $_ -match '^CHECK ' }
        }
        if ($proc.ExitCode) {
            $details = Get-Content -LiteralPath $smokeLog -Encoding UTF8 | Select-String '^SKIFF ' | Select-Object -Last 1
            throw "Smoke failed ($($proc.ExitCode)) $details"
        }
        Write-Output 'Native checks passed'
    } finally {
        Remove-Item -LiteralPath $smokeLog -ErrorAction SilentlyContinue
        node prototype/bundle.cjs
    }
    return
}
node prototype/bundle.cjs
if ($LASTEXITCODE) { throw 'Frontend build failed' }
cargo build --locked --manifest-path src-tauri/Cargo.toml --release
if ($LASTEXITCODE) { throw 'Native build failed' }
$dest = Join-Path $PSScriptRoot $(if ($SideBySide) { 'out\Skiff-Tabs' } else { 'out\Skiff' })
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -LiteralPath "$target\release\skiff.exe" -Destination "$dest\Skiff.exe"
$loader = "$target\release\WebView2Loader.dll"
if (Test-Path -LiteralPath $loader) { Copy-Item -LiteralPath $loader -Destination $dest }
Copy-Item -LiteralPath 'desktop-guide.md' -Destination $dest
Compress-Archive -LiteralPath $dest -DestinationPath "$PSScriptRoot\out\Skiff-Windows-x64.zip" -Force
Write-Output "$dest\Skiff.exe"
