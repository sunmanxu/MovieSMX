; MovieSMX 安装器收尾页：装完直接问「要不要打开」「要不要钉到任务栏」
; 只用 $R0..$R3 寄存器，不额外声明 Var：makensis 对未引用变量报 warning 6001，
; 而 electron-builder 把 warning 当错误。

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!macro customFinishPage
  Function MovieSMXFinishShow
    !insertmacro MUI_HEADER_TEXT "MovieSMX 安装完成" "装好了，接下来顺手弄一下？"

    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateCheckbox} 0 0 100% 14u "立即打开 MovieSMX"
    Pop $R0
    ${NSD_SetState} $R0 ${BST_CHECKED}

    ${NSD_CreateCheckbox} 0 22u 100% 14u "把 MovieSMX 钉到任务栏，以后一点就开"
    Pop $R1
    ${NSD_SetState} $R1 ${BST_CHECKED}

    ${NSD_CreateLabel} 0 50u 100% 40u "弹幕服务已经跟软件一起装好，第一次打开会自动启动，不用再单独配置。"
    Pop $0

    ; 最后一页：按钮写「完成」，同时把「上一步」关掉，免得多点一下
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:完成"
    GetDlgItem $0 $HWNDPARENT 3
    EnableWindow $0 0

    nsDialogs::Show
  FunctionEnd

  Function MovieSMXFinishLeave
    ${NSD_GetState} $R1 $R2
    ${If} $R2 == ${BST_CHECKED}
      CreateDirectory "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
      CreateShortCut "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\MovieSMX.lnk" "$INSTDIR\MovieSMX.exe" "" "$INSTDIR\MovieSMX.exe" 0 SW_SHOWNORMAL "" "MovieSMX"
    ${EndIf}

    ${NSD_GetState} $R0 $R3
    ${If} $R3 == ${BST_CHECKED}
      ExecShell "" "$INSTDIR\MovieSMX.exe"
    ${EndIf}
  FunctionEnd

  Page custom MovieSMXFinishShow MovieSMXFinishLeave
!macroend
