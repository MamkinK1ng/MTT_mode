Set objShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")

strDir = objFSO.GetParentFolderName(WScript.ScriptFullName)
strPs1 = objFSO.BuildPath(strDir, "stop_server.ps1")

exitCode = objShell.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & strPs1 & """", 0, True)

If exitCode = 0 Then
    MsgBox "Сервер остановлен.", vbInformation, "MTT ICM Charts"
Else
    MsgBox "Сервер не найден — похоже, он уже не запущен.", vbInformation, "MTT ICM Charts"
End If
