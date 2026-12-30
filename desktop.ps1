param([switch]$Test, [switch]$SideBySide, [switch]$ExitTest, [switch]$MeasureUI, [switch]$Package)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$win = $IsWindows -or $PSVersionTable.PSEdition -eq 'Desktop'
$exe = if ($win) { 'skiff.exe' } else { 'skiff' }
# Windows-only flag: macOS and Linux have no hidden window style.
$hide = if ($win) { @{ WindowStyle = 'Hidden' } } else { @{} }
$cache = if ($win) { Join-Path $env:LOCALAPPDATA 'SkiffBuild' } else { '' }
if ($win -and (Test-Path -LiteralPath "$cache\cargo\bin\cargo.exe")) {
    $env:CARGO_HOME = "$cache\cargo"
    $env:RUSTUP_HOME = "$cache\rustup"
    $env:CARGO_TARGET_DIR = "$cache\target"
    $env:Path = "$cache\cargo\bin;$cache\mingw64\bin;$env:Path"
}
if ($Package) {
    if ($Test -or $ExitTest -or $MeasureUI -or $SideBySide) { throw 'Package separately from native tests' }
    $version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$' -or ((Get-Content src-tauri/Cargo.toml | Where-Object { $_ -match '^version\s*=' } | Select-Object -First 1) -ne ('version = "' + $version + '"'))) { throw 'Check package version' }
    $env:CARGO_PROFILE_RELEASE_STRIP = 'symbols'
    $env:CARGO_ENCODED_RUSTFLAGS = (@($PSScriptRoot,$HOME) | ForEach-Object { "--remap-path-prefix=$_=/build" }) -join [char]31
}
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PSScriptRoot 'src-tauri/target' }
# A clean WebView must use a matching host DB, including its IndexedDB sync base.
$isolatedTest = $ExitTest -or ($Test -and !($env:SKIFF_RESTART_TEST -or $env:SKIFF_TREE_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST -or $env:SKIFF_LIVE_TEST -or $env:SKIFF_DAEMON_TEST))
if ($MeasureUI -and (!$win -or !$Test -or !$isolatedTest -or $ExitTest)) { throw 'Use -Test -MeasureUI on Windows without live test flags' }
if ($isolatedTest) {
    if ($env:SKIFF_RESTART_TEST -or $env:SKIFF_TREE_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST -or $env:SKIFF_LIVE_TEST) { throw "Run ExitTest without live test flags" }
    $previousProfile = $env:WEBVIEW2_USER_DATA_FOLDER
    $previousExit = $env:SKIFF_EXIT_TEST
    $profileDir = Join-Path ([IO.Path]::GetTempPath()) ("SkiffExit-" + [guid]::NewGuid())
    $env:WEBVIEW2_USER_DATA_FOLDER = $profileDir
    $previousIsolated = $env:SKIFF_ISOLATED_TEST
    $env:SKIFF_ISOLATED_TEST = '1'
    if ($ExitTest) { $env:SKIFF_EXIT_TEST = '1' }
}
if ($Test -or $ExitTest) {
    $priorBench = $env:SKIFF_UI_BENCH
    $env:SKIFF_UI_BENCH = if ($MeasureUI) { '1' } else { '0' }
    # Only these are for the signed-in CLIs. A smoke build starts none without it.
    $priorReal = $env:SKIFF_REAL_PROVIDERS
    if ($env:SKIFF_LIVE_TEST -or $env:SKIFF_AGENT_TEST -or $env:SKIFF_TEAM_TEST -or $env:SKIFF_TREE_TEST) { $env:SKIFF_REAL_PROVIDERS = '1' }
    $smokeLog = [System.IO.Path]::GetTempFileName()
    $proc = $null
    try {
        node prototype/bundle.cjs --smoke
        if ($LASTEXITCODE) { throw 'Smoke frontend build failed' }
        cargo build --locked --manifest-path src-tauri/Cargo.toml --features smoke
        if ($LASTEXITCODE) { throw 'Smoke build failed' }
        $passes = if (!$ExitTest) { 1 } elseif ($env:SKIFF_EXIT_STALL -eq '1') { 2 } else { 4 }
        foreach ($pass in 1..$passes) {
            $proc = Start-Process -FilePath (Join-Path $target "debug/$exe") -PassThru @hide -RedirectStandardOutput $smokeLog
            $timeout = if ($env:SKIFF_AGENT_TEST -eq '1' -or $env:SKIFF_TEAM_TEST -eq '1' -or $env:SKIFF_TREE_TEST -or $env:SKIFF_RESTART_TEST) { 600000 } else { 60000 }
            if ($MeasureUI) {
                $seen = 0
                $until = [DateTime]::UtcNow.AddMilliseconds($timeout)
                while (!$proc.WaitForExit(120) -and [DateTime]::UtcNow -lt $until) {
                    $points = @(Get-Content -LiteralPath $smokeLog | Where-Object { $_ -match '^CHECK .*"action":"render"' })
                    if ($points.Count -le $seen) { continue }
                    $seen = $points.Count
                    $all = Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" -Property ProcessId,ParentProcessId
                    $ids = @($proc.Id)
                    do {
                        $more = @($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object { $_.ProcessId })
                        $ids += $more
                    } while ($more.Count)
                    $processes = Get-Process -Id $ids -ErrorAction SilentlyContinue
                    if ($processes.Count -lt 2) { throw 'WebView2 process not found' }
                    $memory = ($processes | Measure-Object PrivateMemorySize64 -Sum).Sum
                    Write-Output "Sample $seen Skiff + $($processes.Count-1) WebView2 processes private bytes $memory"
                    # Classify only our sampled children. Do not print command
                    # lines or count the user's existing WebView2 clients.
                    $roles = @{}
                    foreach ($child in $processes) {
                        $role = 'Skiff'
                        if ($child.Id -ne $proc.Id) {
                            $argsText = (Get-CimInstance Win32_Process -Filter "ProcessId = $($child.Id)" -Property CommandLine -ErrorAction SilentlyContinue).CommandLine
                            $role = if ($argsText -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
                        }
                        $roles[$role] += $child.PrivateMemorySize64
                    }
                    Write-Output ("Memory breakdown bytes " + ($roles | ConvertTo-Json -Compress))
                }
                Get-Content -LiteralPath $smokeLog | Where-Object { $_ -match '^CHECK ' }
                if (!$proc.HasExited) { throw 'Native benchmark timeout' }
                if (!$proc.ExitCode -and $seen -ne 3) { throw 'Missing native samples' }
            }
            if ($ExitTest -and $env:SKIFF_EXIT_STALL -eq '1' -and $pass -eq 1) {
                if (!$proc.WaitForExit(12000)) {
                    $proc.Kill()
                    $proc.WaitForExit()
                    Get-Content -LiteralPath $smokeLog | Select-String '^CHECK '
                    throw 'Stalled close timeout'
                }
                if (!(Select-String -LiteralPath $smokeLog -Pattern '^CHECK "close-stalled"$')) { throw 'Close stall not reached' }
                Write-Output 'Stalled close recovered'
            }
            if (!$proc.WaitForExit($timeout)) { $proc.Kill(); throw 'Smoke timeout' }
            if ($env:SKIFF_RESTART_TEST) {
                Write-Output "Exited Skiff PID $($proc.Id)"
                Get-Content -LiteralPath $smokeLog -Encoding UTF8 | Where-Object { $_ -match '^CHECK ' }
            }
            if ($env:SKIFF_SECOND_SCREEN) { Get-Content -LiteralPath $smokeLog | Where-Object { $_ -match '^MONITOR ' } }
            if ($proc.ExitCode) {
                $details = Get-Content -LiteralPath $smokeLog -Encoding UTF8 | Select-String '^SKIFF ' | Select-Object -Last 1
                throw "Smoke failed ($($proc.ExitCode)) $details"
            }
            if ($ExitTest) {
                Get-Content -LiteralPath $smokeLog | Where-Object { $_ -match '^CHECK .*"action":"restored"' }
                $marker = if ($pass -lt $passes) { '^CHECK "closing-main"$' } else { '^SKIFF "passed"$' }
                if (!(Select-String -LiteralPath $smokeLog -Pattern $marker)) { throw "Exit check pass $pass incomplete" }
                Write-Output "Exit check pass $pass completed"
            }
        }
        Write-Output 'Native checks passed'
    } finally {
        if ($MeasureUI -and $proc -and !$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
        $env:SKIFF_UI_BENCH = $priorBench
        $env:SKIFF_REAL_PROVIDERS = $priorReal
        if ($isolatedTest) {
            $env:SKIFF_ISOLATED_TEST = $previousIsolated
            $env:WEBVIEW2_USER_DATA_FOLDER = $previousProfile
            $env:SKIFF_EXIT_TEST = $previousExit
            if ((Test-Path -LiteralPath $profileDir) -and (Resolve-Path -LiteralPath $profileDir).Path -eq $profileDir) {
                for ($i = 0; $i -lt 15 -and (Test-Path -LiteralPath $profileDir); $i++) {
                    Start-Sleep -Milliseconds 200
                    Remove-Item -LiteralPath $profileDir -Recurse -Force -ErrorAction SilentlyContinue
                }
                if (Test-Path -LiteralPath $profileDir) { Write-Warning "Temporary WebView profile still in use: $profileDir" }
            }
        }
        Remove-Item -LiteralPath $smokeLog -ErrorAction SilentlyContinue
        node prototype/bundle.cjs
    }
    return
}
node prototype/bundle.cjs
if ($LASTEXITCODE) { throw 'Frontend build failed' }
cargo build --locked --manifest-path src-tauri/Cargo.toml --release
if ($LASTEXITCODE) { throw 'Native build failed' }
if (!$win) {
    # A minimal app bundle; the frontend is embedded in the binary.
    $app = Join-Path $PSScriptRoot 'out/Skiff.app'
    if (Test-Path -LiteralPath $app) { Remove-Item -LiteralPath $app -Recurse -Force }
    New-Item -ItemType Directory -Force -Path "$app/Contents/MacOS", "$app/Contents/Resources" | Out-Null
    Copy-Item -LiteralPath (Join-Path $target 'release/skiff') -Destination "$app/Contents/MacOS/Skiff"
    Copy-Item -LiteralPath (Join-Path $target 'release/skiffd') -Destination "$app/Contents/MacOS/skiffd"
    $version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
    $set = Join-Path ([IO.Path]::GetTempPath()) "skiff-$([guid]::NewGuid()).iconset"
    New-Item -ItemType Directory -Path $set | Out-Null
    foreach ($size in 16, 32, 128, 256, 512) {
        sips -z $size $size src-tauri/icons/mac.png --out "$set/icon_${size}x${size}.png" | Out-Null
        sips -z ($size * 2) ($size * 2) src-tauri/icons/mac.png --out "$set/icon_${size}x${size}@2x.png" | Out-Null
    }
    iconutil -c icns $set -o "$app/Contents/Resources/Skiff.icns"
    Remove-Item -LiteralPath $set -Recurse -Force
    if ($LASTEXITCODE) { throw 'Icon build failed' }
    @"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Skiff</string>
<key>CFBundleDisplayName</key><string>Skiff</string>
<key>CFBundleExecutable</key><string>Skiff</string>
<key>CFBundleIdentifier</key><string>local.skiff.workspace</string>
<key>CFBundleIconFile</key><string>Skiff</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
"@ | Set-Content -LiteralPath "$app/Contents/Info.plist" -Encoding utf8NoBOM
    codesign --force --sign - $app
    if ($LASTEXITCODE) { throw 'Ad-hoc signing failed' }
    Copy-Item -LiteralPath 'desktop-guide.md' -Destination (Join-Path $PSScriptRoot 'out')
    $zip = Join-Path $PSScriptRoot "out/Skiff-macOS-$(uname -m).zip"
    ditto -c -k --keepParent $app $zip
    if ($Package) { & ./packaging/package.ps1 -Version $version }
    Write-Output $app
    return
}
$dest = Join-Path $PSScriptRoot $(if ($SideBySide) { 'out\Skiff-Tabs' } else { 'out\Skiff' })
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -LiteralPath "$target\release\skiff.exe" -Destination "$dest\Skiff.exe"
Copy-Item -LiteralPath (Join-Path $target "release/skiffd.exe") -Destination "$dest/skiffd.exe"
$loader = "$target\release\WebView2Loader.dll"
if (Test-Path -LiteralPath $loader) { Copy-Item -LiteralPath $loader -Destination $dest }
Copy-Item -LiteralPath 'desktop-guide.md' -Destination $dest
Compress-Archive -LiteralPath $dest -DestinationPath "$PSScriptRoot\out\Skiff-Windows-x64.zip" -Force
if ($Package) { & ./packaging/package.ps1 -Version $version }
Write-Output "$dest\Skiff.exe"
