; Assisted installation: keep the standard installer lifecycle and data handling.
!include "MUI2.nsh"
!include "nsDialogs.nsh"

; electron-builder's assisted-installer directory hook appends APP_FILENAME at
; the instfiles page, including during updater-driven /D=... installs. Own the
; directory page here so --updated keeps electron-updater's exact executable
; directory while interactive installs can still choose a destination.
!ifdef allowToChangeInstallationDirectory
  !undef allowToChangeInstallationDirectory
  !define MILLPLAN_ALLOW_CHANGE_INSTALLATION_DIRECTORY
!endif

!ifndef BUILD_UNINSTALLER
  !include "StrContains.nsh"

  Var MillplanDesktopCheckbox
  Var MillplanDesktopChoice
  Var MillplanShortcutsVisited

  !macro customWelcomePage
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  !macro customPageAfterChangeDir
    !ifdef MILLPLAN_ALLOW_CHANGE_INSTALLATION_DIRECTORY
      !insertmacro skipPageIfUpdated
      !insertmacro MUI_PAGE_DIRECTORY
      ; Restore the upstream flag after assistedInstaller.nsh has skipped its
      ; sanitizer so installUtil.nsh keeps the normal reinstall semantics.
      !define allowToChangeInstallationDirectory
    !endif
    Page custom MillplanShortcutsPage MillplanShortcutsLeave
    ; Like the upstream assisted template, attach normalization to the later
    ; MUI instfiles page so it sees the directory selected in the wizard. A raw
    ; custom Page does not consume this MUI callback definition.
    !ifdef MILLPLAN_ALLOW_CHANGE_INSTALLATION_DIRECTORY
      ; This macro is expanded from assistedInstaller.nsh after electron-builder
      ; has registered StdUtils. Defining it in the earlier custom include makes
      ; ${isUpdated} fail to compile because its plugin is not available yet.
      Function MillplanInstFilesPre
        ${IfNot} ${isUpdated}
        ${AndIfNot} ${Silent}
        ${AndIfNot} ${FileExists} "$INSTDIR\${PRODUCT_FILENAME}.exe"
          ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
          ${If} $0 == ""
            StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
          ${EndIf}
        ${EndIf}
      FunctionEnd
      !define MUI_PAGE_CUSTOMFUNCTION_PRE MillplanInstFilesPre
    !endif
  !macroend

  Function MillplanShortcutsPage
    StrCpy $MillplanShortcutsVisited "true"
    !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose how to open Millplan."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 24u "A Start menu shortcut will be created. You can also add a desktop shortcut."
    Pop $0
    ${NSD_CreateCheckbox} 0 35u 100% 12u "Create a desktop shortcut"
    Pop $MillplanDesktopCheckbox
    ${If} $MillplanDesktopChoice == ${BST_UNCHECKED}
      ${NSD_Uncheck} $MillplanDesktopCheckbox
    ${Else}
      ${NSD_Check} $MillplanDesktopCheckbox
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function MillplanShortcutsLeave
    ${NSD_GetState} $MillplanDesktopCheckbox $MillplanDesktopChoice
  FunctionEnd

  !macro customInstall
    ; The standard installer owns shortcut creation and uninstall cleanup.
    ; Refresh links which survived an update, but never recreate an absent
    ; desktop link because its absence may be an explicit user preference.
    ${If} ${isUpdated}
      ${If} ${FileExists} "$newStartMenuLink"
        CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
      ${EndIf}
      ${If} ${FileExists} "$newDesktopLink"
        CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${EndIf}
    ${EndIf}

    ; MillplanDesktopChoice is unset when a silent update skips this page, so
    ; only apply the checkbox to an interactive installation.
    ${IfNot} ${Silent}
      ${If} $MillplanShortcutsVisited == "true"
        ${If} $MillplanDesktopChoice == ${BST_UNCHECKED}
          Delete "$newDesktopLink"
        ${Else}
          CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
          ClearErrors
          WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !macroend
!endif
