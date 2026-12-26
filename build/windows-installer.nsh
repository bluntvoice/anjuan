!macro AnjuanOnlyCurrentUser
  ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ${GetParameters} $R9
  ${GetOptions} $R9 "/allusers" $R7
  ${If} $R8 != ""
  ${OrIfNot} ${Errors}
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "Anjuan supports current-user installation only."
    SetErrorLevel 42
    Quit
  ${EndIf}
  ${GetOptions} $R9 "--delete-app-data" $R7
  ${IfNot} ${Errors}
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "Uninstall preserves application data."
    SetErrorLevel 42
    Quit
  ${EndIf}
  ${If} ${isForceRun}
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "Installation and application launch are separate."
    SetErrorLevel 42
    Quit
  ${EndIf}
!macroend

!macro AnjuanRunGuard operation
  InitPluginsDir
  File "/oname=$PLUGINSDIR\anjuan-install-guard.exe" "${ANJUAN_INSTALL_GUARD}"
  nsExec::ExecToStack '"$PLUGINSDIR\anjuan-install-guard.exe" "${operation}" "$INSTDIR" "${APP_ID}" "${VERSION}" "${APP_EXECUTABLE_FILENAME}" "${UNINSTALL_FILENAME}" "${INSTALL_REGISTRY_KEY}" "${UNINSTALL_REGISTRY_KEY}" "${ANJUAN_PAYLOAD_PATH_LENGTH}"'
  Pop $R8
  Pop $R9
  ${If} $R8 != 0
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "The application installation could not continue. Preserve the existing files and use the matching installer.$\r$\n$R9"
    SetErrorLevel 42
    Quit
  ${EndIf}
!macroend

!macro customInit
  !insertmacro AnjuanOnlyCurrentUser
!macroend

!macro customUnInit
  !insertmacro AnjuanOnlyCurrentUser
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !insertmacro AnjuanOnlyCurrentUser
    !insertmacro AnjuanRunGuard verify
  !else
    !insertmacro AnjuanRunGuard install
  !endif
!macroend

!macro customInstall
  !insertmacro AnjuanRunGuard record
  ; Notify Windows Explorer to refresh desktop/start-menu shortcut icon cache after install/upgrade.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  !insertmacro AnjuanRunGuard remove
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
