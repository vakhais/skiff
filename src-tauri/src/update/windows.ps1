$ErrorActionPreference='Stop'
$dir=$env:SKIFF_UPDATE_DIR
$dest=$env:SKIFF_UPDATE_DEST
$mark=$env:SKIFF_UPDATE_MARK
$version=$env:SKIFF_UPDATE_VERSION
$exe=Join-Path $dest 'Skiff.exe'
$daemon=Join-Path $dest 'skiffd.exe'
$backup=Join-Path $dir 'previous'
# Skiff.exe goes last: until then the old app can start and repair a half swap.
$files=@('skiffd.exe','WebView2Loader.dll','desktop-guide.md','Skiff.exe')
function Remove-SkiffStage{
    if((Split-Path $dir -Leaf) -like '.skiff-update-*' -and (Split-Path $dir) -eq (Split-Path $dest)){
        # The marker goes last so the next start can finish a partial cleanup.
        for($i=0;$i -lt 10;$i++){
            Get-ChildItem -LiteralPath $dir -Force | Where-Object {$_.Name -ne '.skiff-swap'} | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
            if(!(Get-ChildItem -LiteralPath $dir -Force | Where-Object {$_.Name -ne '.skiff-swap'})){
                Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
                return
            }
            Start-Sleep -Milliseconds 200
        }
    }
}
function Start-PreviousSkiff($result){
    Remove-Item Env:SKIFF_UPDATE_ACK -ErrorAction SilentlyContinue
    $env:SKIFF_UPDATE_RESULT=$result
    Start-Process -FilePath $exe -WorkingDirectory $dest
}
# A rename on one volume. A killed helper never leaves a partly written file.
# With an aside path even a running executable gives way.
function Move-SkiffFile($source,$target,$aside){
    for($i=0;$i -lt 50;$i++){
        try{
            if($aside){
                Get-Process -Name skiffd -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $daemon} | Stop-Process -Force -ErrorAction SilentlyContinue
            }
            if(Test-Path -LiteralPath $target){
                $keep=if($aside){$aside}else{[NullString]::Value}
                [IO.File]::Replace($source,$target,$keep)
            }else{[IO.File]::Move($source,$target)}
            return
        }catch{Start-Sleep -Milliseconds 200}
    }
    throw 'File still busy'
}
function Wait-SkiffFile($path){
    for($i=0;$i -lt 50;$i++){
        try{
            $item=Get-Item -LiteralPath $path
            if($item.IsReadOnly){$item.IsReadOnly=$false}
            [IO.File]::Open($path,'Open','ReadWrite','None').Dispose()
            return
        }catch{Start-Sleep -Milliseconds 200}
    }
    throw 'File still busy'
}
# Get-FileHash is missing when the app was started from PowerShell 7.
function Get-SkiffHash($path){
    [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($path)))
}
$old=Get-Process -Id $env:SKIFF_UPDATE_PID -ErrorAction SilentlyContinue
if($old -and !$old.WaitForExit(30000)){Remove-SkiffStage;exit 1}
try{
    # Nothing is replaced until every file is free and the backup is complete.
    New-Item -ItemType Directory -Path $backup | Out-Null
    foreach($name in $files){
        $target=Join-Path $dest $name
        if(Test-Path -LiteralPath $target){
            Wait-SkiffFile $target
            Copy-Item -LiteralPath $target -Destination (Join-Path $backup $name)
        }
    }
}catch{
    Remove-SkiffStage
    Start-PreviousSkiff 'install_locked'
    exit 1
}
try{
    foreach($name in $files){Move-SkiffFile (Join-Path $dir "Skiff\$name") (Join-Path $dest $name)}
    $child=Start-Process -FilePath $exe -WorkingDirectory $dest -PassThru
    for($i=0;$i -lt 150;$i++){
        if((Test-Path -LiteralPath $mark) -and (Get-Content -Raw -LiteralPath $mark -ErrorAction SilentlyContinue) -eq $version){break}
        if($child.HasExited){throw 'Startup failed'}
        Start-Sleep -Milliseconds 200
    }
    if($i -eq 150){exit 2}
}catch{
    # The new app may have left its daemon running before it failed.
    $restored=$true
    $failed=Join-Path $dir 'failed'
    New-Item -ItemType Directory -Path $failed -Force | Out-Null
    foreach($name in $files){
        $original=Join-Path $backup $name
        $target=Join-Path $dest $name
        if(!(Test-Path -LiteralPath $original)){continue}
        try{
            if((Test-Path -LiteralPath $target) -and (Get-SkiffHash $original) -eq (Get-SkiffHash $target)){continue}
            $copy=Join-Path $dir 'restore'
            Copy-Item -LiteralPath $original -Destination $copy -Force
            Move-SkiffFile $copy $target (Join-Path $failed $name)
        }catch{$restored=$false}
    }
    if($restored){Remove-SkiffStage}
    Start-PreviousSkiff $(if($restored){'rolled_back'}else{'rollback_incomplete'})
    exit 1
}
$reg='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Skiff'
if((Get-ItemProperty $reg -ErrorAction SilentlyContinue).InstallLocation -eq $dest){
    Set-ItemProperty $reg DisplayVersion $version -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $mark -ErrorAction SilentlyContinue
Remove-SkiffStage
