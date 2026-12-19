; Custom NSIS hooks for Jerry Windows Installer
; Escapes PowerShell variables with $$ so NSIS only expands $INSTDIR.

!macro customInstall
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$inst = ''$INSTDIR''; $$cur = [Environment]::GetEnvironmentVariable(''Path'', ''User''); $$parts = @(); if ($$cur) { $$parts = $$cur.Split('';'') | Where-Object { $$_ -and ($$_ -ne $$inst) } }; $$next = (@($$parts + $$inst)) -join '';''; [Environment]::SetEnvironmentVariable(''Path'', $$next, ''User''); [Environment]::SetEnvironmentVariable(''JERRY_HOME'', $$inst, ''User'')"'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$inst = ''$INSTDIR''; $$cur = [Environment]::GetEnvironmentVariable(''Path'', ''User''); if ($$cur) { $$next = (($$cur.Split('';'')) | Where-Object { $$_ -and ($$_ -ne $$inst) }) -join '';''; [Environment]::SetEnvironmentVariable(''Path'', $$next, ''User'') }; [Environment]::SetEnvironmentVariable(''JERRY_HOME'', '''', ''User'')"'
!macroend
