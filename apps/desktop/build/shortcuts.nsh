!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customPageAfterChangeDir
  Var desktopCheckbox
  Var menuCheckbox
  Var desktopChoice
  Var menuChoice

  Page custom showShortcutChoices readShortcutChoices

  Function showShortcutChoices
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "快捷方式" "选择从哪里打开 SuperWiki。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${If} $menuChoice == ""
      StrCpy $desktopChoice ${BST_CHECKED}
      StrCpy $menuChoice ${BST_CHECKED}
      ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        !insertmacro setLinkVars
        ${IfNot} ${FileExists} "$oldDesktopLink"
          StrCpy $desktopChoice ${BST_UNCHECKED}
        ${EndIf}
        ${IfNot} ${FileExists} "$oldStartMenuLink"
          StrCpy $menuChoice ${BST_UNCHECKED}
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${NSD_CreateCheckbox} 0 0 100% 14u "创建桌面快捷方式"
    Pop $desktopCheckbox
    ${NSD_SetState} $desktopCheckbox $desktopChoice
    ${NSD_CreateCheckbox} 0 22u 100% 14u "在开始菜单中添加 SuperWiki"
    Pop $menuCheckbox
    ${NSD_SetState} $menuCheckbox $menuChoice
    nsDialogs::Show
  FunctionEnd

  Function readShortcutChoices
    ${NSD_GetState} $desktopCheckbox $desktopChoice
    ${NSD_GetState} $menuCheckbox $menuChoice
  FunctionEnd
!macroend

!macro customInstall
  ${If} ${isUpdated}
    ; A retained .lnk can still point at a previous installation directory.
    ; Refresh only entries the user kept, and launch the installed binary directly.
    StrCpy $launchLink "$appExe"
    StrCpy $keepShortcuts "false"
    ${If} ${FileExists} "$newStartMenuLink"
      !insertmacro addStartMenuLink $keepShortcuts
    ${EndIf}
    ${If} ${FileExists} "$newDesktopLink"
      !insertmacro addDesktopLink $keepShortcuts
    ${EndIf}
  ${ElseIf} $menuChoice != ""
    StrCpy $keepShortcuts "false"
    ${If} $menuChoice == ${BST_CHECKED}
      !insertmacro addStartMenuLink $keepShortcuts
    ${Else}
      WinShell::UninstShortcut "$newStartMenuLink"
      Delete "$newStartMenuLink"
      StrCpy $launchLink "$appExe"
    ${EndIf}
    ${If} $desktopChoice == ${BST_CHECKED}
      !insertmacro addDesktopLink $keepShortcuts
    ${Else}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
  ${EndIf}
!macroend
