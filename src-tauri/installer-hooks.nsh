!macro NSIS_HOOK_PREUNINSTALL
  ; Best-effort: remove LAN firewall rules created by the app (group LlamaValet).
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all group=LlamaValet'

  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "卸载 LlamaValet 时是否一并清理用户数据？$\n$\n是(Y)：全部删除，恢复到安装前的状态$\n否(N)：保留配置、模型登记、统计、日志与 WebView 数据" IDNO lv_keep_data
  RMDir /r "$APPDATA\llama-valet"
  RMDir /r "$LOCALAPPDATA\com.llamavalet.desktop"
lv_keep_data:
!macroend
