# Служба-наблюдатель VOY для Windows: запускает server.js и перезапускает его
# после сбоя. Запускается скрыто через ярлык в автозагрузке.
$ErrorActionPreference = "Continue"

$repoDir = Split-Path -Parent $PSScriptRoot
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Error "node.exe не найден в PATH"
    exit 1
}
$node = $nodeCommand.Source

$logDir = Join-Path $repoDir "data"
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$logFile = Join-Path $logDir "server.log"
$pidFile = Join-Path $logDir "server-service.pid"

# Не допускаем запуск двух копий наблюдателя в одном сеансе пользователя.
$mutex = New-Object System.Threading.Mutex($false, "Local\VOYServerWatchdog")
$ownsMutex = $false
try {
    $ownsMutex = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
    $ownsMutex = $true
}
if (-not $ownsMutex) {
    exit 0
}
[System.IO.File]::WriteAllText($pidFile, "$PID")

Set-Location -LiteralPath $repoDir
if (-not $env:HOST) { $env:HOST = "0.0.0.0" }
if (-not $env:PORT) { $env:PORT = "3000" }

try {
    while ($true) {
        if ((Test-Path -LiteralPath $logFile) -and ((Get-Item -LiteralPath $logFile).Length -gt 5MB)) {
            Move-Item -LiteralPath $logFile -Destination ($logFile + ".old") -Force
        }
        $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Add-Content -LiteralPath $logFile -Encoding UTF8 -Value "[$stamp] Запуск VOY на $($env:HOST):$($env:PORT)"
        & $node server.js 2>&1 | ForEach-Object {
            Add-Content -LiteralPath $logFile -Encoding UTF8 -Value ([string]$_)
        }
        $exitCode = $LASTEXITCODE
        $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Add-Content -LiteralPath $logFile -Encoding UTF8 -Value "[$stamp] Сервер остановлен (код $exitCode). Перезапуск через 5 секунд."
        Start-Sleep -Seconds 5
    }
} finally {
    if ($ownsMutex) {
        try { $mutex.ReleaseMutex() } catch {}
    }
    $mutex.Dispose()
    try {
        if ((Test-Path -LiteralPath $pidFile) -and ([System.IO.File]::ReadAllText($pidFile).Trim() -eq "$PID")) {
            Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}
