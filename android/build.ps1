param(
    [string]$Output = ""
)

$ErrorActionPreference = "Stop"
$androidDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoDir = Split-Path -Parent $androidDir
if (-not $Output) {
    $Output = Join-Path $repoDir "releases\VOY-3.3.apk"
}
$Output = [System.IO.Path]::GetFullPath($Output)

# aapt2 (как и некоторые другие нативные утилиты Android SDK) не открывает
# каталоги с кириллицей в пути. Для вызовов инструментов используем короткий
# ASCII-путь Windows (например, C:\Users\2DC8~1\...), если он доступен.
function Get-ShortPath {
    param([string]$Path)
    try {
        $short = (& cmd.exe /c "for %I in (`"$Path`") do @echo %~sI" 2>$null | Select-Object -First 1)
        if ($short) {
            $short = $short.Trim()
            if ($short -and $short -notmatch '[^\x00-\x7F]') { return $short }
        }
    } catch {}
    return $Path
}

$nativeAndroidDir = Get-ShortPath $androidDir
$buildDir = Join-Path $nativeAndroidDir "build"

function Find-Tool {
    param([string]$Path, [string]$Description)
    if (-not (Test-Path -LiteralPath $Path)) {
        throw "Не найден $Description`: $Path"
    }
    return $Path
}

function Invoke-BuildTool {
    param([string]$Description, [scriptblock]$Action)
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "Ошибка на шаге: $Description (код $LASTEXITCODE)"
    }
}

$sdk = $env:ANDROID_HOME
if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not (Test-Path -LiteralPath $sdk)) {
    throw "Android SDK не найден. Укажите ANDROID_HOME или установите SDK в $sdk"
}

$buildTools = Get-ChildItem -LiteralPath (Join-Path $sdk "build-tools") -Directory |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "aapt2.exe") } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $buildTools) { throw "В Android SDK нет build-tools." }
$buildToolsDir = $buildTools.FullName

$platform = Get-ChildItem -LiteralPath (Join-Path $sdk "platforms") -Directory |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "android.jar") } |
    Sort-Object Name -Descending | Select-Object -First 1
if (-not $platform) { throw "В Android SDK нет установленной платформы (android.jar)." }
$androidJar = Get-ShortPath (Join-Path $platform.FullName "android.jar")

$aapt2 = Find-Tool (Join-Path $buildToolsDir "aapt2.exe") "aapt2"
$d8 = Find-Tool (Join-Path $buildToolsDir "d8.bat") "d8"
$zipalign = Find-Tool (Join-Path $buildToolsDir "zipalign.exe") "zipalign"
$apksigner = Find-Tool (Join-Path $buildToolsDir "apksigner.bat") "apksigner"

$javacCommand = Get-Command javac -ErrorAction SilentlyContinue
if (-not $javacCommand) { throw "javac не найден. Установите JDK 17+." }
$javac = $javacCommand.Source
$jdkBins = @(
    (Split-Path -Parent $javac),
    (Join-Path $env:ProgramFiles "Java\jdk-20\bin"),
    (Join-Path $env:ProgramFiles "Java\jdk-17\bin")
)
if ($env:JAVA_HOME) { $jdkBins = @(Join-Path $env:JAVA_HOME "bin") + $jdkBins }
if (Test-Path -LiteralPath "C:\Program Files\Java") {
    $jdkBins += Get-ChildItem -LiteralPath "C:\Program Files\Java" -Directory |
        ForEach-Object { Join-Path $_.FullName "bin" }
}
$keytool = $null
foreach ($bin in ($jdkBins | Select-Object -Unique)) {
    $candidate = Join-Path $bin "keytool.exe"
    if (Test-Path -LiteralPath $candidate) { $keytool = $candidate; break }
}
if (-not $keytool) { throw "keytool не найден. Установите JDK." }
$jar = Find-Tool (Join-Path (Split-Path -Parent $keytool) "jar.exe") "jar"

$resDir = Join-Path $nativeAndroidDir "res"
$manifest = Join-Path $nativeAndroidDir "AndroidManifest.xml"
$sourceDir = Join-Path $nativeAndroidDir "src"

if (Test-Path -LiteralPath $buildDir) {
    Remove-Item -LiteralPath $buildDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir "gen") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir "classes") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir "dex") | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Output) | Out-Null

$compiledResources = Join-Path $buildDir "resources.zip"
$baseApk = Join-Path $buildDir "base-unsigned.apk"
$classesJar = Join-Path $buildDir "classes.jar"
$dexDir = Join-Path $buildDir "dex"
$alignedApk = Join-Path $buildDir "base-aligned.apk"
$signedApk = Join-Path $buildDir "VOY-3.3-signed.apk"

Write-Host "[1/6] Компиляция ресурсов..."
Invoke-BuildTool "aapt2 compile" { & $aapt2 compile --dir $resDir -o $compiledResources }

Write-Host "[2/6] Сборка манифеста и ресурсов APK..."
Invoke-BuildTool "aapt2 link" {
    & $aapt2 link -o $baseApk -I $androidJar --manifest $manifest -R $compiledResources `
        --java (Join-Path $buildDir "gen") --min-sdk-version 24 --target-sdk-version 34 `
        --version-code 1 --version-name "3.3.0" --auto-add-overlay
}

Write-Host "[3/6] Компиляция Java..."
$javaFiles = @()
$javaFiles += Get-ChildItem -LiteralPath $sourceDir -Recurse -Filter "*.java" | ForEach-Object { $_.FullName }
$javaFiles += Get-ChildItem -LiteralPath (Join-Path $buildDir "gen") -Recurse -Filter "*.java" | ForEach-Object { $_.FullName }
Invoke-BuildTool "javac" {
    & $javac -encoding UTF-8 -source 8 -target 8 -bootclasspath $androidJar `
        -d (Join-Path $buildDir "classes") @javaFiles
}
Invoke-BuildTool "jar classes" {
    & $jar --create --file $classesJar -C (Join-Path $buildDir "classes") .
}

Write-Host "[4/6] Сборка classes.dex..."
Invoke-BuildTool "d8" {
    & $d8 --release --lib $androidJar --min-api 24 --output $dexDir $classesJar
}
Invoke-BuildTool "add classes.dex" {
    & $jar --update --file $baseApk -C $dexDir classes.dex
}
Invoke-BuildTool "zipalign" {
    & $zipalign -f -p 4 $baseApk $alignedApk
}

Write-Host "[5/6] Подпись APK..."
$debugKeystore = Join-Path $nativeAndroidDir ".signing\debug.keystore"
if (-not (Test-Path -LiteralPath $debugKeystore)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $debugKeystore) | Out-Null
    Invoke-BuildTool "keytool" {
        & $keytool -genkeypair -v -keystore $debugKeystore -storepass android -alias androiddebugkey `
            -keypass android -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000
    }
}
Invoke-BuildTool "apksigner sign" {
    & $apksigner sign --ks $debugKeystore --ks-key-alias androiddebugkey `
        --ks-pass pass:android --key-pass pass:android `
        --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true `
        --min-sdk-version 24 --out $signedApk $alignedApk
}

Write-Host "[6/6] Проверка подписи..."
Invoke-BuildTool "apksigner verify" { & $apksigner verify --verbose --print-certs $signedApk }

Copy-Item -LiteralPath $signedApk -Destination $Output -Force
$file = Get-Item -LiteralPath $Output
$hash = (Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash
Write-Host ""
Write-Host "Готово: $($file.FullName)"
Write-Host "Размер: $([math]::Round($file.Length / 1KB, 1)) КБ"
Write-Host "SHA-256: $hash"
