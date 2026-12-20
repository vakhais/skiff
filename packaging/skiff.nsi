Unicode true
RequestExecutionLevel user
!include MUI2.nsh
!include x64.nsh
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skiff"
Name "Skiff ${VERSION}"
OutFile "..\out\release\Skiff-${VERSION}-windows-x64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Skiff"
Icon "..\src-tauri\icons\icon.ico"
UninstallIcon "..\src-tauri\icons\icon.ico"
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Skiff"
VIAddVersionKey "FileDescription" "Skiff Desktop Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Skiff contributors"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Skiff.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Skiff requires Windows x64." /SD IDOK
    Abort
  ${EndIf}
  MessageBox MB_OKCANCEL "Skiff ${VERSION} -> $INSTDIR" /SD IDOK IDOK +2
  Abort
FunctionEnd

!macro CheckFile file
  IfFileExists "$INSTDIR\${file}" 0 done_${file}
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\${file}", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r0'
  ${If} $0 == -1
    MessageBox MB_ICONSTOP|MB_OK "Close Skiff and skiffd after all tasks finish, then try again." /SD IDOK
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
  done_${file}:
!macroend

Section "Skiff"
  !insertmacro CheckFile Skiff.exe
  !insertmacro CheckFile skiffd.exe
  !insertmacro CheckFile WebView2Loader.dll
  SetOutPath "$INSTDIR"
  File "..\out\Skiff\Skiff.exe"
  File "..\out\Skiff\skiffd.exe"
  File "..\out\Skiff\WebView2Loader.dll"
  File "..\out\Skiff\desktop-guide.md"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\Skiff.lnk" "$INSTDIR\Skiff.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Skiff"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Skiff.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro CheckFile Skiff.exe
  !insertmacro CheckFile skiffd.exe
  !insertmacro CheckFile WebView2Loader.dll
  Delete "$SMPROGRAMS\Skiff.lnk"
  Delete "$INSTDIR\Skiff.exe"
  Delete "$INSTDIR\skiffd.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\desktop-guide.md"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
