!macro NSIS_HOOK_PREUNINSTALL
  ; Best-effort: remove LAN firewall rules created by the app (group LlamaHerd).
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all group=LlamaHerd'

  MessageBox MB_YESNO|MB_ICONQUESTION "卸载 LlamaHerd 时是否保留用户数据？$\n$\n是(Y)：保留配置、模型登记、统计、日志与 WebView 数据$\n否(N)：全部删除，恢复到安装前的状态" IDYES llh_keep_data
  RMDir /r "$APPDATA\llama-hub"
  RMDir /r "$LOCALAPPDATA\com.llamaherd.desktop"
llh_keep_data:
!macroend
