$procs = Get-CimInstance Win32_Process -Filter "Name='python.exe' or Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -like '*uvicorn*' -and $_.CommandLine -like '*server:app*' }

if (-not $procs) {
    Write-Output "not_running"
    exit 1
}

foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force
}

Write-Output "stopped:$(@($procs).Count)"
exit 0
