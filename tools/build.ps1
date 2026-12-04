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
foreach ($item in @("assets", "lib", "renderer", "main.js", "preload.js", "package.json")) {
  Copy-Item -LiteralPath (Join-Path $projectRoot $item) -Destination $appDir -Recurse -Force
}

$exe = Join-Path $outputDir "Lumi Music.exe"
Move-Item -LiteralPath (Join-Path $outputDir "electron.exe") -Destination $exe -Force

$readme = @(
  'Lumi Music',
  '',
  '启动：双击“Lumi Music.exe”',
  '本地音乐：进入“资料库”，导入文件或文件夹。',
  '在线音乐：进入“在线音乐”搜索并试听。',
  '桌面宠物：点击右上角迷你按钮；鼠标靠近会唤醒，拖动机器人可移动。',
  '宠物右键：播放/暂停、打开播放器、退出。'
)
Set-Content -LiteralPath (Join-Path $outputDir "使用说明.txt") -Value $readme -Encoding UTF8

Write-Host "Done: $exe"
