Set objShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")

strDir = objFSO.GetParentFolderName(WScript.ScriptFullName)
strBat = objFSO.BuildPath(strDir, "run_hidden.bat")

' 0 = hidden window, False = don't wait for it to finish (server keeps running after this exits)
objShell.Run """" & strBat & """", 0, False

WScript.Sleep 1500
objShell.Run "http://127.0.0.1:8766", 1, False
