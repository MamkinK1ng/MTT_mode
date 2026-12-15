# Auto-backup: stage everything, commit if there's anything new, push if remote is set up.
# Safe to run on a schedule. Writes one line to backup.log per non-trivial event.

Set-Location -LiteralPath $PSScriptRoot
$log = Join-Path $PSScriptRoot 'backup.log'
function Log([string]$m) { "$(Get-Date -Format s)  $m" | Add-Content -Path $log -Encoding utf8 }

$env:GIT_TERMINAL_PROMPT = '0'

# Stage everything.
& git add -A *>$null
if ($LASTEXITCODE -ne 0) { Log "git add failed (exit $LASTEXITCODE)"; exit 1 }

# Commit if there's anything new.
$status = & git status --porcelain
if ($LASTEXITCODE -ne 0) { Log "git status failed (exit $LASTEXITCODE)"; exit 1 }
if (-not [string]::IsNullOrWhiteSpace(($status -join ''))) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm"
    & git commit -m "auto-backup $stamp" *>$null
    if ($LASTEXITCODE -ne 0) { Log "git commit failed (exit $LASTEXITCODE)"; exit 1 }
    Log "commit $stamp"
}

# Push if there's an origin remote. "Everything up-to-date" is fine.
$remote = & git remote
if ($remote -match 'origin') {
    $pushOut = & git push origin HEAD 2>&1
    if ($LASTEXITCODE -ne 0) {
        Log ("push failed: " + (($pushOut | ForEach-Object { $_.ToString() }) -join ' | '))
        exit 1
    }
}

exit 0
