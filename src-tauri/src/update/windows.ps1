$ErrorActionPreference='Stop'
$dir=$env:SKIFF_UPDATE_DIR
$dest=$env:SKIFF_UPDATE_DEST
$mark=$env:SKIFF_UPDATE_MARK
$version=$env:SKIFF_UPDATE_VERSION
$exe=Join-Path $dest 'Skiff.exe'
$backup=Join-Path $dir 'previous'
$files=@('skiffd.exe','WebView2Loader.dll','desktop-guide.md','Skiff.exe')
$old=Get-Process -Id $env:SKIFF_UPDATE_PID -ErrorAction SilentlyContinue
if($old -and !$old.WaitForExit(30000)){exit 1}
New-Item -ItemType Directory -Path $backup | Out-Null
function Copy-SkiffFile($source,$target){
    for($i=0;$i -lt 50;$i++){
        try{Copy-Item -LiteralPath $source -Destination $target -Force;return}
        catch{Start-Sleep -Milliseconds 200}
    }
    throw 'File still busy'
}
$changed=@()
try{
    foreach($name in $files){
        $target=Join-Path $dest $name
        if(Test-Path -LiteralPath $target){Copy-SkiffFile $target (Join-Path $backup $name)}
        $changed+=$name
        Copy-SkiffFile (Join-Path $dir "Skiff\$name") $target
    }
    $child=Start-Process -FilePath $exe -WorkingDirectory $dest -PassThru
    for($i=0;$i -lt 150;$i++){
        if((Test-Path -LiteralPath $mark) -and (Get-Content -Raw -LiteralPath $mark) -eq $version){break}
        if($child.HasExited){throw 'Startup failed'}
        Start-Sleep -Milliseconds 200
    }
    if($i -eq 150){exit 2}
}catch{
    foreach($name in $changed){
        $original=Join-Path $backup $name
        if(Test-Path -LiteralPath $original){Copy-SkiffFile $original (Join-Path $dest $name)}
    }
    Remove-Item Env:SKIFF_UPDATE_ACK -ErrorAction SilentlyContinue
    Start-Process -FilePath $exe -WorkingDirectory $dest
    exit 1
}
$reg='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Skiff'
if((Get-ItemProperty $reg -ErrorAction SilentlyContinue).InstallLocation -eq $dest){
    Set-ItemProperty $reg DisplayVersion $version
}
Remove-Item -LiteralPath $mark
if((Split-Path $dir -Leaf) -like '.skiff-update-*' -and (Split-Path $dir) -eq (Split-Path $dest)){
    Remove-Item -LiteralPath $dir -Recurse -Force
}
