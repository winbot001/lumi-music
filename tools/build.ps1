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
# Phase 7 全屏/会议抑制由主进程调用 tools/fullscreen-watch.ps1，漏打会让抑制静默失效。
$toolsSrc = Join-Path $projectRoot "tools\fullscreen-watch.ps1"
if (Test-Path -LiteralPath $toolsSrc) {
  $toolsDst = Join-Path $appDir "tools"
  New-Item -ItemType Directory -Path $toolsDst -Force | Out-Null
  Copy-Item -LiteralPath $toolsSrc -Destination $toolsDst -Force
} else {
  Write-Warning "tools\fullscreen-watch.ps1 not found; fullscreen suppression will degrade silently."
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
  & $rcedit $exe --set-icon $iconIco --set-version-string ProductName "Lumi Music" --set-version-string FileDescription "Lumi Music" --set-version-string OriginalFilename "Lumi Music.exe" --set-file-version 2.0.0 --set-product-version 2.0.0
  if ($LASTEXITCODE -ne 0) {
    throw "rcedit failed with exit code $LASTEXITCODE"
  }
  Write-Host "Stamped exe icon & metadata via: $rcedit"
} else {
  Write-Warning "rcedit-x64.exe or assets\icon.ico not found; executable keeps default Electron icon."
}

$readme = @(
  'Lumi Music v2.0.0（Windows 绿色免安装版）',
  '',
  '【启动方法】',
  '1. 请先将整个压缩包完整解压到本地文件夹（不要在压缩包内直接双击）。',
  '2. 双击“Lumi Music.exe”即可启动。',
  '3. 若 Windows 首次弹出安全提示，点击“更多信息 -> 仍要运行”即可。',
  '',
  '【导入音乐】',
  '- 直接把音乐文件或文件夹拖进窗口，或在设置页「曲库管理」里选择目录导入。',
  '- 左侧「在线音乐」可搜索试听公开曲库。',
  '',
  '【窗口与入口】',
  '- 左上角三个圆点：红色收起主窗口（桌宠留在桌面）、黄色最小化到任务栏、绿色最大化/还原。',
  '- 右上角四个按钮：窗口置顶、宽屏/紧凑迷你窗切换、待播队列、设置（齿轮）。',
  '- 搜索框 Ctrl+K 随时搜歌或切换功能；Space 播放暂停，P/N 切歌，L 喜欢，M 静音，Q 队列。',
  '- 「正在播放」页右上角「沉浸舞台」进入全屏歌词舞台。',
  '',
  '【桌面宠物 Lumi】',
  '- 左侧栏底部「桌面宠物 Lumi」：收起主窗口，只留桌宠陪你。',
  '- 摸头、戳天线、按胸口核心、长按、快速甩一下都有不同反应；鼠标靠近会看你。',
  '- 右键桌宠可以切换「小日子活动」：安静敲木鱼（可以手敲，攒功德）、敲代码工作、扫地整理、捧杯休息。',
  '- 播放音乐时它会跟着节拍跳舞；半夜会自动安静、变暗、放慢动作。',
  '- 设置页可开关「桌面漫步」（沿屏幕底部来回溜达、贴边偷看）与「机器人轻拟声音效」。',
  '',
  '【番茄钟】',
  '- 左侧栏「番茄钟」一键开始 25 分钟专注：桌宠会安静下来陪着你，结束时会举手庆祝并提醒休息。',
  '',
  '【AI 对话（可选）】',
  '- 左侧栏「跟 Lumi 说一句」可直接问问题或下指令，例如「下一首」「开始专注 25 分钟」「打开桌面歌词」。',
  '- 想让它联网查资料：设置页「对话与联网搜索」选择预设（默认 DeepSeek），填入自己的 API Key，点「测试连接」；',
  '  测试通过后会自动启用大模型对话，之后回答问题会给出详细内容与参考来源链接。',
  '- 不填 Key 也能用：所有指令与音乐问答都在本地完成，断网也不影响。',
  '',
  '【数据与隐私】',
  '- 曲库列表、设置、记忆（见面天数/常听歌曲等）都保存在本机用户目录，不会上传任何服务器。',
  '- 设置页「记忆与隐私」可以查看它记住了什么，支持导出或一键清空。',
  '- API Key 使用系统加密存储，不会写进日志，也不会随压缩包分发。',
  '',
  '【常见问题】',
  '- 托盘图标：右键可快速播放/暂停、切歌、显隐桌宠、开关免打扰与开机自启。',
  '- 全局快捷键：Ctrl+Alt+Space 播放暂停，Ctrl+Alt+←/→ 切歌，Ctrl+Alt+H 显隐桌宠。',
  '- 想彻底移除：直接删除程序文件夹即可，本地音乐文件不受影响。'
)
Set-Content -LiteralPath (Join-Path $outputDir "使用说明.txt") -Value $readme -Encoding UTF8

Write-Host "Done: $exe"
