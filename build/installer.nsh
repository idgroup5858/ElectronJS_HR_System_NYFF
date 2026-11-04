; Terminallar hodisalarni shu kompyuterga yuboradi, boshqa kompyuterlar UI'ni ochadi —
; shuning uchun o'rnatishda Windows Firewall'da dastur va 3001-port ochiladi.
; Qoida nomlari — "NYFF HR" (asl "HR System" qoidalariga tegilmaydi).

!macro customInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="NYFF HR"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="NYFF HR 3001"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="NYFF HR" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="NYFF HR 3001" dir=in action=allow protocol=TCP localport=3001'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="NYFF HR"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="NYFF HR 3001"'
!macroend
