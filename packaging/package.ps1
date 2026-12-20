param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dest = Join-Path $root 'out/release'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
if ($IsMacOS) {
    if ((uname -m) -ne 'arm64') { throw 'Use an Apple Silicon build host' }
    $app = Join-Path $root 'out/Skiff.app'
    $bin = "$app/Contents/MacOS"
} else {
    $bin = Join-Path $root 'out/Skiff'
}
foreach ($name in 'Skiff','skiffd') {
    $file = if ($IsMacOS) { "$bin/$name" } else { "$bin/$name.exe" }
    $bytes = [IO.File]::ReadAllBytes($file)
    foreach ($encoding in [Text.Encoding]::ASCII,[Text.Encoding]::Unicode) {
        $text = $encoding.GetString($bytes)
        foreach ($path in $HOME,$root) {
            if ($text.Contains($path)) { throw "Personal build path in $name" }
        }
    }
}
if ($IsMacOS) {
    $artifact = "$dest/Skiff-$Version-macos-arm64.dmg"
    codesign --verify --strict --deep $app
    if ($LASTEXITCODE) { throw 'Invalid app signature' }
    $stage = mktemp -d
    if ($LASTEXITCODE -or !$stage) { throw 'Cannot create DMG source' }
    try {
        ditto $app "$stage/Skiff.app"
        if ($LASTEXITCODE) { throw 'App copy failed' }
        ln -s /Applications "$stage/Applications"
        if ($LASTEXITCODE) { throw 'Cannot link Applications' }
        hdiutil create -ov -volname "Skiff $Version" -srcfolder $stage -format UDZO $artifact
        if ($LASTEXITCODE) { throw 'DMG failed' }
        hdiutil verify $artifact
        if ($LASTEXITCODE) { throw 'DMG verification failed' }
    } finally {
        if (Test-Path "$stage/Applications") { unlink "$stage/Applications" }
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
} else {
    $artifact = "$dest/Skiff-$Version-windows-x64-setup.exe"
    $compiler = $env:SKIFF_MAKENSIS
    if (!$compiler) {
        $cache = Join-Path $env:LOCALAPPDATA 'SkiffBuild/nsis-3.13'
        $compiler = "$cache/nsis-3.13/makensis.exe"
        if (!(Test-Path $compiler)) {
            New-Item -ItemType Directory -Force -Path $cache | Out-Null
            Invoke-WebRequest 'https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip' -OutFile "$cache/compiler.zip"
            if ((Get-FileHash "$cache/compiler.zip").Hash -ne 'ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8') { throw 'NSIS checksum mismatch' }
            Expand-Archive "$cache/compiler.zip" $cache -Force
        }
    }
    & $compiler /V2 "/DVERSION=$Version" "$PSScriptRoot/skiff.nsi"
    if ($LASTEXITCODE) { throw 'NSIS failed' }
}
$platform = if ($IsMacOS) { 'macos-arm64' } else { 'windows-x64' }
$source = if ($IsMacOS) { 'Skiff-macOS-arm64.zip' } else { 'Skiff-Windows-x64.zip' }
$archive = "$dest/Skiff-$Version-$platform.zip"
Copy-Item -LiteralPath "$root/out/$source" -Destination $archive -Force
foreach ($file in $artifact,$archive) {
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $(Split-Path $file -Leaf)" | Set-Content -Encoding ascii "$file.sha256"
    Write-Output $file
}
