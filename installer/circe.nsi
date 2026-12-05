; Circe installer. Per-user: no administrator prompt, installs under %LOCALAPPDATA%\Programs\Circe.
; Build with:  bun run build:installer   (needs makensis; the exes come from bun run build:win)
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef DIST
  !define DIST "..\dist"
!endif

Name "Circe"
OutFile "${DIST}/Circe-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Circe"
InstallDirRegKey HKCU "Software\Circe" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "Circe ${VERSION}"

!define MUI_ICON "../apps/web/public/favicon.ico"
!define MUI_UNICON "../apps/web/public/favicon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\circe.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Circe now"
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Start Circe when I sign in to Windows"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION RegisterAutostart

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function RegisterAutostart
  ; The same call the Setup page makes: a sign-in task that starts Circe in the tray.
  nsExec::ExecToLog '"$INSTDIR\circe-cli.exe" install'
FunctionEnd

Section "Circe"
  ; An older Circe may be running: ask it to stop (its apps keep running) so its files can be replaced.
  IfFileExists "$INSTDIR\circe-cli.exe" 0 +2
    nsExec::ExecToLog '"$INSTDIR\circe-cli.exe" quit'
  Sleep 800

  SetOutPath "$INSTDIR"
  File "${DIST}/circe.exe"
  File "${DIST}/circe-cli.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\Circe"
  CreateShortcut "$SMPROGRAMS\Circe\Circe.lnk" "$INSTDIR\circe.exe"
  CreateShortcut "$SMPROGRAMS\Circe\Uninstall Circe.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Circe.lnk" "$INSTDIR\circe.exe"

  WriteRegStr HKCU "Software\Circe" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "DisplayName" "Circe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "Publisher" "Mizzenmast Technologies"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "DisplayIcon" "$INSTDIR\circe.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog '"$INSTDIR\circe-cli.exe" quit'
  nsExec::ExecToLog '"$INSTDIR\circe-cli.exe" uninstall'
  Sleep 800
  Delete "$INSTDIR\circe.exe"
  Delete "$INSTDIR\circe-cli.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Circe\Circe.lnk"
  Delete "$SMPROGRAMS\Circe\Uninstall Circe.lnk"
  RMDir "$SMPROGRAMS\Circe"
  Delete "$DESKTOP\Circe.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Circe"
  DeleteRegKey HKCU "Software\Circe"
  ; Your data (projects, settings, backups) in %LOCALAPPDATA%\Circe is left alone, and so are your running apps.
SectionEnd
