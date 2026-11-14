; NSIS installer hooks (bundle.windows.nsis.installerHooks in tauri.windows.conf.json).
;
; Settings -> Activation -> "Start JarvOS when I sign in to Windows" writes one value
; to the user's Run key, and Task Manager may add an on/off mark for it
; (src-tauri/src/autostart.rs). Uninstalling removes both, so Windows keeps no
; start-up entry for a program that is gone. Not during an update: the
; updater runs the installer with /UPDATE, and a user who ticked the box keeps it.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "JarvOS"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "JarvOS"
  ${EndIf}
!macroend
