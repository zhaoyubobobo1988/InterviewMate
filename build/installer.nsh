!macro customUnInstall
  ${ifNot} ${isUpdated}
    # One-click uninstall enters silent mode after its confirmation. Check the original /S flag.
    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "/S" $R1
    ${if} ${Errors}
      ClearErrors
      ${if} ${FileExists} "$APPDATA\${PRODUCT_FILENAME}\*.*"
        MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 "是否保留本机的面试记录和个性化配置？$\r$\n选择“否”将删除 InterviewMate 的本机数据。" IDNO imRemoveLocalData
        Goto imKeepLocalData
        imRemoveLocalData:
          RMDir /r "$APPDATA\${PRODUCT_FILENAME}"
        imKeepLocalData:
      ${endif}
    ${endif}
  ${endif}
!macroend
