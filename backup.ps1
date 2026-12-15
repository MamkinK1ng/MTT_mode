# Auto-backup: stage everything, commit if there's anything new, push if remote is set up.
# Safe to run on a schedule. No output if nothing changed.

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$log = Join-Path $PSScriptRoot 'backup.log'
function Log([string]$m) { "$(Get-Date -Format s)  $m" | Add-Content -Path $log -Encoding utf8 }

try {
    git add -A | Out-Null
    $status = git status --porcelain
    if (-not [string]::IsNullOrWhiteSpace($status)) {
        $stamp = Get-Date -Format "yyyy-MM-dd HH:mm"
        git commit -m "auto-backup $stamp" --quiet
        Log "commit $stamp"
    }
    # Push only if a remote named 'origin' is configured.
    $remote = git remote
    if ($remote -match 'origin') {
        $push = git push origin HEAD 2>&1
        if ($LASTEXITCODE -ne 0) { Log ("push failed: " + ($push -join '; ')) }
    }
} catch {
    Log ("ERROR: " + $_.Exception.Message)
    exit 1
}
