param(
  [string]$ElectronDist = ""
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\portable.ps1"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$projectRoot = Split-Path -Parent $PSScriptRoot
$distRoot = Join-Path $projectRoot 'dist'
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath "$projectRoot\package.json" | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid package version' }
$cert = Get-LumiSigner

if (!$ElectronDist) {
  $ElectronDist = "$projectRoot\node_modules\electron\dist"
  if (!(Test-Path -LiteralPath "$ElectronDist\electron.exe")) {
    $ElectronDist = 'F:\VS_t\winbots-completion\apps\desktop\node_modules\electron\dist'
  }
}
$ElectronDist = (Resolve-Path -LiteralPath $ElectronDist).Path
# Pinned to electron-v37.10.3-win32-x64.zip (npm electron/checksums.json).
$sourceHash = '8D205E25B40DA3ADA4A08C92F32BFBD8E8D38EDB4BFE443DEEA77FC9DE685BAC'
$rcedit = "$projectRoot\tools\rcedit-x64.exe"
if (!(Test-Path -LiteralPath $rcedit)) {
  $rcedit = "$env:LOCALAPPDATA\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe"
}
if ((Get-FileHash -LiteralPath $rcedit).Hash -ne 'AB53500D556FD824636621BCA7DBECD8583BA181891C3E9EFDCF16B72A28B0CD') {
  throw 'Expected winCodeSign 2.6.0 rcedit-x64.exe'
}

$stage = Join-Path $projectRoot ('.agent-progress\portable-' + [guid]::NewGuid())
$outputDir = Join-Path $stage 'Lumi Music'
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
Write-Host "Staging in $stage"
$files = @{}
function Copy-Payload($Source, $Name) {
  $target = Join-Path $outputDir $Name
  $files[$Name] = (Get-FileHash -LiteralPath $Source).Hash
  [IO.Directory]::CreateDirectory((Split-Path -Parent $target)) | Out-Null
  Copy-Item -LiteralPath $Source -Destination $target
}

# Hash the complete runtime manifest (UTF-8, ordinal "path SHA256" rows, LF).
# Only the Electron sample app is omitted from the upstream archive.
Copy-Payload "$ElectronDist\electron.exe" 'Lumi Music.exe'
if ($files['Lumi Music.exe'] -ne $sourceHash) { throw 'Expected original Electron 37.10.3 x64' }
$runtime = Get-ChildItem -LiteralPath $ElectronDist -File -Force | Where-Object Name -ne 'electron.exe'
foreach ($item in $runtime) { Copy-Payload $item.FullName $item.Name }
foreach ($item in Get-ChildItem -LiteralPath "$ElectronDist\locales" -File -Force) {
  Copy-Payload $item.FullName "locales\$($item.Name)"
}
[string[]]$rows = foreach ($name in $files.Keys) {
  if ($name -eq 'Lumi Music.exe') { "electron.exe $sourceHash" }
  else { "$name $($files[$name])" }
}
[Array]::Sort($rows, [StringComparer]::Ordinal)
$sha = [Security.Cryptography.SHA256]::Create()
$manifest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($rows -join "`n")))
$sha.Dispose()
if ([BitConverter]::ToString($manifest).Replace('-', '') -ne '87D8DD0AD6653D58142D2C8A6130C0DB66977FABC041B12AA911861FBD4BBB63') {
  throw 'Electron runtime files differ from the pinned 37.10.3 x64 distribution'
}
# Never recurse into untracked profiles, previews or test output.
$appFiles = git -C $projectRoot ls-files -- lib renderer assets ':!assets/preview'
if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate tracked application resources' }
foreach ($required in @('assets/icon.ico','renderer/index.html','renderer/app.js','renderer/pet.html',
    'renderer/pet.js','renderer/lyrics.html','renderer/lyrics.js','lib/store.js')) {
  if ($appFiles -notcontains $required) { throw "Missing resource: $required" }
}
foreach ($item in $appFiles + @('main.js','preload.js','package.json','tools/fullscreen-watch.ps1')) {
  $name = $item.Replace('/', '\')
  if ($name -notmatch '^(lib\\[\w-]+\.js|renderer\\[\w-]+\.(js|css|html)|assets\\(covers\\demo-\d+\.svg|icon(-64)?\.png|tray\.png|icon\.ico)|main\.js|preload\.js|package\.json|tools\\fullscreen-watch\.ps1)$') {
    throw "Unexpected application file: $name"
  }
  Copy-Payload "$projectRoot\$name" "resources\app\$name"
}

$exe = Join-Path $outputDir 'Lumi Music.exe'

if ((Get-FileHash -LiteralPath $exe).Hash -ne $sourceHash) { throw 'Expected original Electron 37.10.3 x64' }
Write-Host "Original Electron SHA256 $sourceHash"
& $rcedit $exe --set-icon "$outputDir\resources\app\assets\icon.ico" --set-version-string ProductName "Lumi Music" --set-version-string FileDescription "Lumi Music" --set-version-string OriginalFilename "Lumi Music.exe" --set-file-version $version --set-product-version $version
if ($LASTEXITCODE -ne 0) { throw "rcedit failed: $LASTEXITCODE" }

# Any PE resource change must precede signing.
$signature = Set-AuthenticodeSignature -LiteralPath $exe -Certificate $cert -HashAlgorithm SHA256
if ($signature.Status -ne 'Valid') { throw $signature.StatusMessage }
$signedHash = (Get-FileHash -LiteralPath $exe).Hash
$files['Lumi Music.exe'] = $signedHash
Write-LumiShortcut "$outputDir\启动 Lumi Music.lnk"

$readme = @(
  "Lumi Music v$version（Windows 绿色免安装版）",
  '',
  '【启动方法】',
  '1. 请先将整个压缩包完整解压到本地文件夹（不要在压缩包内直接双击）。',
  '2. 双击「Lumi Music.exe」启动，也可使用同目录「启动 Lumi Music」快捷方式。',
  '3. 请保留整个文件夹结构。快捷方式图标来自 resources\app\assets\icon.ico。',
  "4. 签名主体为 $($cert.Subject)。自签证书仅在已信任它的系统上有效，Windows 仍可能显示安全提示。",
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
foreach ($name in @('启动 Lumi Music.lnk','使用说明.txt')) {
  $files[$name] = (Get-FileHash -LiteralPath "$outputDir\$name").Hash
}
Assert-LumiPackage $outputDir $files $cert $version $signedHash

$zipName = "Lumi-Music-v$version-win-portable.zip"
$zip = Join-Path $stage $zipName
[IO.Compression.ZipFile]::CreateFromDirectory($outputDir, $zip, 'Optimal', $true, [Text.Encoding]::UTF8)
$check = Join-Path $stage 'unpacked'
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $check, [Text.Encoding]::UTF8)
Assert-LumiPackage "$check\Lumi Music" $files $cert $version $signedHash

# Only publish after both copies pass. Keep previous outputs for recovery.
[IO.Directory]::CreateDirectory($distRoot) | Out-Null
$backup = Join-Path $stage 'previous'
[IO.Directory]::CreateDirectory($backup) | Out-Null
$oldDir = Join-Path $distRoot 'Lumi Music'
$oldZip = Join-Path $distRoot $zipName
try {
  if (Test-Path -LiteralPath $oldDir) { [IO.Directory]::Move($oldDir, "$backup\Lumi Music") }
  if (Test-Path -LiteralPath $oldZip) { [IO.File]::Move($oldZip, "$backup\$zipName") }
  [IO.Directory]::Move($outputDir, $oldDir)
  [IO.File]::Move($zip, $oldZip)
} catch {
  if (!(Test-Path -LiteralPath $outputDir)) { [IO.Directory]::Move($oldDir, $outputDir) }
  if (Test-Path -LiteralPath "$backup\Lumi Music") { [IO.Directory]::Move("$backup\Lumi Music", $oldDir) }
  if (Test-Path -LiteralPath "$backup\$zipName") { [IO.File]::Move("$backup\$zipName", $oldZip) }
  throw
}
Write-Host "Done: $oldZip"
