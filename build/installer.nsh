; Extra installer steps, picked up by electron-builder (build/installer.nsh).
;
; Adds a "Start Snapture when I sign in" box to the setup, ticked by default.
; Start with Windows belongs to Snapture's own settings, which it applies every
; time it starts, so the setup doesn't touch the registry itself: it leaves the
; choice in setup-startup.txt next to the settings, and Snapture adopts it on
; its first run (main.cjs, adoptSetupChoices). An update leaves the setting
; however the user set it.

!ifndef BUILD_UNINSTALLER
  ; This file is read before electron-builder loads these itself
  !include MUI2.nsh
  !include nsDialogs.nsh
  !include LogicLib.nsh

  Var StartupBox
  Var StartupChoice

  ; Always install for the current user, so the setup skips the
  ; "all users or just me" page and never asks for admin rights
  !macro customInstallMode
    StrCpy $isForceCurrentInstall "1"
  !macroend

  !macro customPageAfterChangeDir
    Page custom StartupPageCreate StartupPageLeave
  !macroend

  ; Updates run silently, so they never show this page
  Function StartupPageCreate
    !insertmacro MUI_HEADER_TEXT "Start with Windows" "Choose whether Snapture starts when you sign in."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 0 100% 12u "Start Snapture when I sign in"
    Pop $StartupBox
    ${if} $StartupChoice == ${BST_UNCHECKED}
      ${NSD_Uncheck} $StartupBox
    ${else}
      ${NSD_Check} $StartupBox
    ${endif}
    nsDialogs::Show
  FunctionEnd

  Function StartupPageLeave
    ${NSD_GetState} $StartupBox $StartupChoice
  FunctionEnd

  !macro customInstall
    ${ifNot} ${isUpdated}
      ; A silent install never shows the page, so it takes the default
      ${if} $StartupChoice == ""
        StrCpy $StartupChoice ${BST_CHECKED}
      ${endif}
      CreateDirectory "$APPDATA\Snapture"
      FileOpen $0 "$APPDATA\Snapture\setup-startup.txt" w
      ${if} $StartupChoice == ${BST_CHECKED}
        FileWrite $0 "on"
      ${else}
        FileWrite $0 "off"
      ${endif}
      FileClose $0
    ${endif}
  !macroend
!endif

!macro customUnInstall
  ; An update runs the old uninstaller too; only a real uninstall removes the
  ; sign-in entry Snapture made for itself
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.snapture.app"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.snapture.app"
    Delete "$APPDATA\Snapture\setup-startup.txt"
  ${endif}
!macroend
