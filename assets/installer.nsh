!macro customInstall
  DetailPrint "Optimizing Prism disk usage..."
  nsExec::ExecToLog '"$SYSDIR\compact.exe" /C /EXE:LZX /Q /S:"$INSTDIR" "$INSTDIR\*"'
  Pop $0
!macroend