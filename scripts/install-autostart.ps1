# Регистрирует задачу планировщика Windows для запуска VOY при входе пользователя.
# Права администратора не нужны: задача создаётся для текущего пользователя.
param([switch]$Start)

$ErrorActionPreference = "Stop"

$repoDir = Split-Path -Parent $PSScriptRoot
$serviceScript = Join-Path $PSScriptRoot "server-service.ps1"
$upnpScript = Join-Path $PSScriptRoot "upnp-forward.js"
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not (Test-Path -LiteralPath $serviceScript)) { throw "Не найден $serviceScript" }
if (-not (Test-Path -LiteralPath $upnpScript)) { throw "Не найден $upnpScript" }
if (-not $node) { throw "node.exe не найден в PATH" }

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

# Вторая задача поддерживает проброс порта на роутере: UPnP-правила на некоторых
# роутерах со временем исчезают, поэтому скрипт проверяет и обновляет их каждые 20 секунд.
$upnpTaskName = "VOY Port Forward"
$upnpAction = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"& '$node' '$upnpScript' --watch`"" `
    -WorkingDirectory $repoDir
$upnpTrigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
Register-ScheduledTask -TaskName $upnpTaskName -Action $upnpAction -Trigger $upnpTrigger `
    -Settings $settings -Description "VOY port forwarding watchdog (UPnP)" -Force | Out-Null

# Удаляем ярлык из старой версии установщика, если он остался.
$legacyShortcut = Join-Path ([Environment]::GetFolderPath("Startup")) "VOY Server.lnk"
if (Test-Path -LiteralPath $legacyShortcut) {
    Remove-Item -LiteralPath $legacyShortcut -Force
}

if ($Start) {
    Start-ScheduledTask -TaskName $taskName
    Start-ScheduledTask -TaskName $upnpTaskName
}
Write-Host "Автозапуск установлен. Задачи планировщика: $taskName, $upnpTaskName"
