; Registers the Windows service, and keeps it out of the way while its files are replaced.

!macro customCheckAppRunning
  ; The service would start the app again as fast as anyone could close it. "net stop" waits until it's done.
  nsExec::Exec '"$SYSDIR\net.exe" stop RemoteMorrowHost'
  Pop $0
!macroend

!macro customInstall
  DetailPrint "Starting the RemoteMorrow service"
  nsExec::ExecToStack '"$INSTDIR\resources\service\RemoteMorrow.Service.exe" install'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "The RemoteMorrow service couldn't be installed, so this computer can't be reached yet.$\r$\n$\r$\n$1" /SD IDOK
    SetErrorLevel 1
  ${EndIf}
!macroend

!macro customUnInstall
  ; An update removes the old version first. The pairing and PIN have to survive that.
  ${If} ${isUpdated}
    nsExec::Exec '"$INSTDIR\resources\service\RemoteMorrow.Service.exe" uninstall'
  ${Else}
    nsExec::Exec '"$INSTDIR\resources\service\RemoteMorrow.Service.exe" uninstall --purge'
  ${EndIf}
  Pop $0
!macroend
