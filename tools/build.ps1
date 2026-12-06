param(
  [string]$ElectronDist = ""
)

$ErrorActionPreference = "Stop"

$projectRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$distRoot = [System.IO.Path]::GetFullPath((Join-Path $projectRoot "dist")).TrimEnd('\')
$outputDir = [System.IO.Path]::GetFullPath((Join-Path $distRoot "Lumi Music")).TrimEnd('\')

function Assert-PathInside([string]$Path, [string]$Parent) {
  $prefix = $Parent.TrimEnd('\') + '\'
  if (-not $Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to modify a path outside the project: $Path"
  }
}

Assert-PathInside $distRoot $projectRoot
Assert-PathInside $outputDir $projectRoot

if (-not $ElectronDist) {
  $candidates = @(
    (Join-Path $projectRoot "node_modules\electron\dist"),
    "F:\VS_t\winbots-completion\apps\desktop\node_modules\electron\dist"
  )
  $ElectronDist = $candidates |
    Where-Object { Test-Path -LiteralPath (Join-Path $_ "electron.exe") } |
    Select-Object -First 1
}

if (-not $ElectronDist -or -not (Test-Path -LiteralPath (Join-Path $ElectronDist "electron.exe"))) {
  throw "Electron runtime was not found. Install dependencies with npm install, or pass -ElectronDist <electron dist folder>."
}

$ElectronDist = [System.IO.Path]::GetFullPath($ElectronDist).TrimEnd('\')

Write-Host "Building Lumi Music..."
if (Test-Path -LiteralPath $outputDir) {
  Remove-Item -LiteralPath $outputDir -Recurse -Force
}
New-Item -ItemType Directory -Path $outputDir | Out-Null

Get-ChildItem -LiteralPath $ElectronDist -Force |
  Copy-Item -Destination $outputDir -Recurse -Force

$runtimeResources = Join-Path $outputDir "resources"
New-Item -ItemType Directory -Path $runtimeResources -Force | Out-Null
$defaultApp = Join-Path $runtimeResources "default_app.asar"
if (Test-Path -LiteralPath $defaultApp) {
  Remove-Item -LiteralPath $defaultApp -Force
}

$appDir = Join-Path $runtimeResources "app"
New-Item -ItemType Directory -Path $appDir -Force | Out-Null
foreach ($item in @("lib", "renderer", "main.js", "preload.js", "package.json")) {
  Copy-Item -LiteralPath (Join-Path $projectRoot $item) -Destination $appDir -Recurse -Force
}
$assetsDst = Join-Path $appDir "assets"
New-Item -ItemType Directory -Path $assetsDst | Out-Null
Get-ChildItem -LiteralPath (Join-Path $projectRoot "assets") -Force |
  Where-Object { $_.Name -ne "preview" } |
  Copy-Item -Destination $assetsDst -Recurse -Force

$exe = Join-Path $outputDir "Lumi Music.exe"
Move-Item -LiteralPath (Join-Path $outputDir "electron.exe") -Destination $exe -Force

$iconIco = Join-Path $projectRoot "assets\icon.ico"
$rceditCandidates = @(
  (Join-Path $projectRoot "tools\rcedit-x64.exe")
)
$cacheRoot = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\winCodeSign"
if (Test-Path -LiteralPath $cacheRoot) {
  $rceditCandidates += (Get-ChildItem -LiteralPath $cacheRoot -Recurse -Filter "rcedit-x64.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
}
$rcedit = $rceditCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if ($rcedit -and (Test-Path -LiteralPath $iconIco)) {
  & $rcedit $exe --set-icon $iconIco --set-version-string ProductName "Lumi Music" --set-version-string FileDescription "Lumi Music" --set-version-string OriginalFilename "Lumi Music.exe" --set-file-version 1.0.0 --set-product-version 1.0.0
  if ($LASTEXITCODE -ne 0) {
    throw "rcedit failed with exit code $LASTEXITCODE"
  }
  Write-Host "Stamped exe icon & metadata via: $rcedit"
} else {
  Write-Warning "rcedit-x64.exe or assets\icon.ico not found; executable keeps default Electron icon."
}

$readme = @(
  'Lumi Music v1.0.0（Windows 绿色免安装版）',
  '',
  '【启动方法】',
  '1. 请先将整个压缩包完整解压到本地文件夹（不要在压缩包内直接双击）。',
  '2. 双击“Lumi Music.exe”即可启动。',
  '3. 若 Windows 首次弹出安全提示，点击“更多信息 -> 仍要运行”即可。',
  '',
  '【常用操作】',
  '- 导入本地音乐：直接把音乐文件或文件夹拖进窗口，或点左上角黄色圆点打开设置页 -> 导入本地音乐。',
  '- 在线音乐：左侧切换到“在线音乐”搜索并试听。',
  '- 视觉与皮肤：正在播放页支持 3D 封面 / 黑胶唱盘切换；设置页内置 8 套配色皮肤与跟随切歌自动换肤。',
  '- 窗口与队列：右上角可开启窗口置顶、弹簧切换宽屏 / 紧凑迷你窗、展开沉浸全屏舞台、打开待播队列。',
  '- 快捷搜索：按 Ctrl+K 随时搜索曲库或切换功能（Space 播放暂停，Q 队列，M 静音，L 喜欢，P/N 切歌）。',
  '- 桌面宠物：点左下角或右上角桌宠按钮切到专注伴随模式；鼠标靠近唤醒，拖动可移动，右键可播控/打开主窗/退出。',
  '',
  '【数据位置】',
  '曲库列表与个人设置保存在系统用户目录（%APPDATA%\lumi-music），可随时删除程序目录不影响本地音频文件。'
)
Set-Content -LiteralPath (Join-Path $outputDir "使用说明.txt") -Value $readme -Encoding UTF8

Write-Host "Done: $exe"
