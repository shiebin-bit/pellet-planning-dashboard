; Assisted installation: keep the standard installer lifecycle and data handling.
!include "MUI2.nsh"
!include "nsDialogs.nsh"

!ifndef BUILD_UNINSTALLER
  Var MillplanDesktopCheckbox
  Var MillplanDesktopChoice

  !macro customWelcomePage
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  !macro customPageAfterChangeDir
    Page custom MillplanShortcutsPage MillplanShortcutsLeave
  !macroend

  Function MillplanShortcutsPage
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
    ; Apply an explicit interactive choice only; silent upgrades keep defaults.
    ${If} $MillplanDesktopChoice == ${BST_UNCHECKED}
      Delete "$newDesktopLink"
    ${EndIf}
  !macroend
!endif
