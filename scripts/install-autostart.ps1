# Регистрирует задачу планировщика Windows для запуска VOY при входе пользователя.
# Права администратора не нужны: задача создаётся для текущего пользователя.
param([switch]$Start)

$ErrorActionPreference = "Stop"

$repoDir = Split-Path -Parent $PSScriptRoot
$serviceScript = Join-Path $PSScriptRoot "server-service.ps1"
if (-not (Test-Path -LiteralPath $serviceScript)) {
    throw "Не найден $serviceScript"
}

$taskName = "VOY Server"
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$serviceScript`"" `
    -WorkingDirectory $repoDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$description = "VOY messenger server (watchdog)"

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Settings $settings -Description $description -Force | Out-Null

# Удаляем ярлык из старой версии установщика, если он остался.
$legacyShortcut = Join-Path ([Environment]::GetFolderPath("Startup")) "VOY Server.lnk"
if (Test-Path -LiteralPath $legacyShortcut) {
    Remove-Item -LiteralPath $legacyShortcut -Force
}

if ($Start) {
    Start-ScheduledTask -TaskName $taskName
}
Write-Host "Автозапуск установлен. Задача планировщика: $taskName"
