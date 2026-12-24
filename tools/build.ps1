param(
  [string]$ElectronDist = "",
  [ValidateSet("electron37","electron45")][string]$RuntimeTarget = "electron45",
  [string]$ElectronArchive = ""
)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\portable.ps1"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$projectRoot = Split-Path -Parent $PSScriptRoot
$distRoot = Join-Path $projectRoot $(if($RuntimeTarget -eq 'electron45'){'dist-performance-final-agent-electron45-eval'}else{'dist-performance-final-agent'})
$runtimeVersion = if($RuntimeTarget -eq 'electron45'){'45.8.2'}else{'37.10.3'}
$profileLabel = if($RuntimeTarget -eq 'electron45'){'Agent Performance Lab Electron45 Eval'}else{'Agent Performance Lab'}
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath "$projectRoot\package.json" | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid package version' }
$cert = Get-LumiSigner

if ($RuntimeTarget -eq 'electron45') {
  if (!$ElectronDist -or !$ElectronArchive) { throw 'Electron45 evaluation requires existing verified local distribution and archive; no download' }
  if ((Get-FileHash -LiteralPath (Resolve-Path -LiteralPath $ElectronArchive).Path).Hash -ne '995589212D0DACEB6E37E828DCC565765C343ABA9BF2B7ACBC4F912C8B1BE3B3') { throw 'Electron45 official ZIP SHA256 mismatch' }
  $sourceHash='6C5E608D5AD6AABC47D95D1FF1769187F511C8D25A3C825EA8C06F47A2063391'
  $expectedManifest='52F1D04BB570BF24D446854A541874012A514055B38F70EBCAE739BECA4440D2'
} else {
  if (!$ElectronDist) {
    $ElectronDist = "$projectRoot\node_modules\electron\dist"
    if (!(Test-Path -LiteralPath "$ElectronDist\electron.exe")) { throw 'Provide a verified Electron37 distribution with -ElectronDist' }
  }
  $sourceHash='8D205E25B40DA3ADA4A08C92F32BFBD8E8D38EDB4BFE443DEEA77FC9DE685BAC'
  $expectedManifest='87D8DD0AD6653D58142D2C8A6130C0DB66977FABC041B12AA911861FBD4BBB63'
}
$ElectronDist = (Resolve-Path -LiteralPath $ElectronDist).Path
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
if ($files['Lumi Music.exe'] -ne $sourceHash) { throw "Expected original Electron $runtimeVersion x64" }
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
if ([BitConverter]::ToString($manifest).Replace('-', '') -ne $expectedManifest) {
  throw "Electron runtime files differ from the pinned $runtimeVersion x64 distribution"
}
# Never recurse into untracked profiles, previews or test output.
$appFiles = git -C $projectRoot ls-files -- lib renderer assets ':!assets/preview'
if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate tracked application resources' }
foreach ($required in @('assets/icon.ico','renderer/index.html','renderer/app.js','renderer/pet.html',
    'renderer/pet.js','renderer/lyrics.html','renderer/lyrics.js','lib/store.js')) {
  if ($appFiles -notcontains $required) { throw "Missing resource: $required" }
}
foreach ($item in $appFiles + @('main.js','preload.js','package.json','tools/fullscreen-watch.ps1','tools/window-inspect.ps1','tools/text-replace.ps1','tools/voice-local.ps1','tools/app-window-verify.ps1','tools/ocr-local.ps1')) {
  $name = $item.Replace('/', '\')
  if ($name -notmatch '^(lib\\[\w-]+\.js|renderer\\[\w-]+\.(js|css|html)|assets\\(covers\\demo-\d+\.svg|pet-actions\\(?:dance|dance-alt|kungfu|kungfu-alt|sword-dance|sword-flight)\.webm|icon(-64)?\.png|tray\.png|icon\.ico)|main\.js|preload\.js|package\.json|tools\\(?:fullscreen-watch|window-inspect|text-replace|voice-local|app-window-verify|ocr-local)\.ps1)$') {
    throw "Unexpected application file: $name"
  }
  Copy-Payload "$projectRoot\$name" "resources\app\$name"
}

# Pin the dependency metadata to the runtime actually shipped in this candidate.
if ($RuntimeTarget -eq 'electron45') {
  $packagePath=Join-Path $outputDir 'resources\app\package.json'
  $pkg=Get-Content -LiteralPath $packagePath -Raw -Encoding UTF8 | ConvertFrom-Json
  $pkg.devDependencies.electron=$runtimeVersion
  [IO.File]::WriteAllText($packagePath,($pkg|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
  $files['resources\app\package.json']=(Get-FileHash -LiteralPath $packagePath).Hash
}
# The fixed window helper must satisfy Windows script policy; do not bypass it.
$helperPath = Join-Path $outputDir 'resources\app\tools\window-inspect.ps1'
$helperSignature = Set-AuthenticodeSignature -LiteralPath $helperPath -Certificate $cert -HashAlgorithm SHA256
if ($helperSignature.Status -ne 'Valid' -or $helperSignature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Window helper signature invalid' }
$files['resources\app\tools\window-inspect.ps1'] = (Get-FileHash -LiteralPath $helperPath).Hash
$replaceHelper = Join-Path $outputDir 'resources\app\tools\text-replace.ps1'
$replaceSignature = Set-AuthenticodeSignature -LiteralPath $replaceHelper -Certificate $cert -HashAlgorithm SHA256
if ($replaceSignature.Status -ne 'Valid' -or $replaceSignature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Text replacement helper signature invalid' }
$files['resources\app\tools\text-replace.ps1'] = (Get-FileHash -LiteralPath $replaceHelper).Hash
$voiceHelper = Join-Path $outputDir 'resources\app\tools\voice-local.ps1'
$voiceSignature = Set-AuthenticodeSignature -LiteralPath $voiceHelper -Certificate $cert -HashAlgorithm SHA256
if ($voiceSignature.Status -ne 'Valid' -or $voiceSignature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Local voice helper signature invalid' }
$files['resources\app\tools\voice-local.ps1'] = (Get-FileHash -LiteralPath $voiceHelper).Hash
$appHelper = Join-Path $outputDir 'resources\app\tools\app-window-verify.ps1'
$appSignature = Set-AuthenticodeSignature -LiteralPath $appHelper -Certificate $cert -HashAlgorithm SHA256
if ($appSignature.Status -ne 'Valid' -or $appSignature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'App-window verifier signature invalid' }
$files['resources\app\tools\app-window-verify.ps1'] = (Get-FileHash -LiteralPath $appHelper).Hash
$ocrHelper = Join-Path $outputDir 'resources\app\tools\ocr-local.ps1'
$ocrSignature = Set-AuthenticodeSignature -LiteralPath $ocrHelper -Certificate $cert -HashAlgorithm SHA256
if ($ocrSignature.Status -ne 'Valid' -or $ocrSignature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Local OCR helper signature invalid' }
$files['resources\app\tools\ocr-local.ps1'] = (Get-FileHash -LiteralPath $ocrHelper).Hash

$exe = Join-Path $outputDir 'Lumi Music.exe'

if ((Get-FileHash -LiteralPath $exe).Hash -ne $sourceHash) { throw "Expected original Electron $runtimeVersion x64" }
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
  "Runtime $runtimeVersion · $profileLabel · 独立启动尚未经现场验收。Electron45 版本是兼容性候选，不是可运行正式版。",
  '完整智能体 Agent Performance Lab 预览（独立配置）。本包为实验候选，非正式发布；Electron 37 已停止支持；Electron45 仅为兼容性候选。独立 exe 启动尚未确认。',
  '请优先使用本机验证版快捷方式。AI 设置中的智能体能力指南包含计划、工作目录、主动检查与窗口观察入口。',
  "Lumi Music v$version（Windows 绿色免安装版）",
  '',
  '【启动方法】',
  '1. 请先将整个压缩包完整解压到本地文件夹（不要在压缩包内直接双击）。',
  '2. 双击「Lumi Music.exe」启动，也可使用同目录「启动 Lumi Music」快捷方式。',
  '3. 请保留整个文件夹结构。快捷方式图标来自 resources\app\assets\icon.ico。',
  "4. 签名主体为 $($cert.Subject)。自签证书仅在已信任它的系统上有效，Windows 仍可能显示安全提示。",
  '',
  '【2.1 独立体验版】',
  "- 本版本使用独立 Lumi Music 2.1 $profileLabel 用户数据目录，不会迁移或覆盖 2.0 或其他实验版的曲库、设置或密钥。",
  '- 左侧三形态入口：音乐空间、曲库工作台、AI 桌面伴侣；共享同一播放状态。',
  '- 设置中经典、水晶、流光、暗夜材质可单独切换并实时调节；水晶模式在支持的 Windows 11 请求原生 Acrylic，实际效果受系统合成设置影响。',
  '- Lumi 的本地 Agent 播放指令等待真实播放器回执；可询问当前曲目、下一曲、队列数量、音量、进度和播放方式。',
  '- 可说“记住我喜欢爵士乐”“查看记忆”“忘记：我喜欢爵士乐”；在桌宠设置中可以管理长期事实/偏好。',
  '- 可说“10分钟后提醒我喝水”“查看提醒”“取消提醒：喝水”。本地提醒在程序运行时执行，退出后下次启动处理到期事项。',
  '- 语音输入默认关闭。配置支持转写的 OpenAI 或自定义服务后，手动录音、确认转写，文字先进入可编辑草稿。录音与服务需明确授权，可能产生 API 费用。',
  '- 真实外部 ASR、麦克风及可见桌面透视仍待用户现场验收，不作为已验证的功能声明。',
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
  '- V2 表演已接入：保留六段静音视频，28 个短动作、14 个姿态、10 段小剧场及 16 种表情统一升级。对话、聆听与执行状态优先。',
  '- 本机已选中文朗读音色不替换，按状态微调语速与语气；口型只响应真实朗读事件，支持无边界事件的稳态降级。实际音色仍需现场体验验收。',
  '- 桌宠设置新增「朗读音色 · 本机输出」，识别本机中文声音，可选择自动推荐或具体声音。点击试听只进行一次固定句子朗读，不会开启自动朗读，不打开麦克风。免打扰、专注、夜间、录音时禁止试听。',
  '- Performance Lab Voice 使用同一个独立 Performance Lab 用户配置；不覆盖旧版程序包，避免同时打开两份 Performance Lab。',
  '- 摸头、戳天线、按胸口核心、长按、快速甩一下都有不同反应；鼠标靠近会看你。',
  '- 右键桌宠「桌宠动作」：跳舞、练功、舞剑、御剑飞行、敲木鱼、捧杯休息。也可以在对话中直接说「跳舞」等指令。',
  '- 开始播放音乐触发舞蹈；完成专注触发练功；成功完成 2 步计划触发舞剑、3 步以上触发御剑。视频无音轨、8 秒一次性播放，自动触发有冷却。',
  '- 已移除桌面漫游、敲代码及扫地；仍可手动拖动桌宠，保留机器人轻拟声音效设置。',
  '',
  '【番茄钟】',
  '- 左侧栏「番茄钟」一键开始 25 分钟专注：桌宠会安静下来陪着你，结束时会举手庆祝并提醒休息。',
  '',
  '【AI 对话（可选）】',
  '- 会话切换安全暂存已知本地计划，旧确认失效；返回原会话点“预览暂存任务”，再次明确确认后才执行。只暂存本次运行的受限本地任务，不跨重启保存。',
  '- 多个聊天会话可切换，新对话不删除旧聊天。默认仅内存；在历史设置中主动开启后加密保存普通对话，不保存任务回执和敏感内容。关闭保存会删除加密历史文件，不删除长期记忆。',
  '- 连续聊天记录、默认折叠网页来源；执行计划先预览再确认。设置 → 任务中心 → 查看计划，可回到原待确认或停止的计划；不会自动执行。',
  '- 普通自然语言可设置准确音量、保存经确认的偏好、安排明确钟点提醒。续跑只允许重新预览尚未完成的全只读后缀。',
  '- 窗口观察支持明确选择少量普通显示复选项，需单次确认目标状态并读回验证；不支持任意点击、填表或发消息。' ,
  '- 选窗截取一帧后，可明确点击本地文字识别（使用 Windows 已装中文或英文 OCR），结果仅本机预览，不保存或自动上传；关闭观察或过期后清空。模型分析截图仍需独立授权。',
  '- 左侧栏「跟 Lumi 说一句」可直接问问题或下指令，例如「下一首」「开始专注 25 分钟」「打开桌面歌词」。',
  '- 想让它联网查资料：设置页「对话与联网搜索」选择预设（默认 DeepSeek），填入自己的 API Key，点「测试连接」；',
  '  测试通过后会自动启用大模型对话，之后回答问题会给出详细内容与参考来源链接。',
  '- 不填 Key 也能用：所有指令与音乐问答都在本地完成，断网也不影响。',
  '',
  '【数据与隐私】',
  '- 曲库列表、设置、长期事实偏好与任务文件保存在本机独立目录。长期记忆与提醒不自动上传；启用外部模型或语音服务后，明确提交的请求会发送到配置的服务。',
  '- 设置页支持查看/删除长期事实偏好；听歌记忆支持导出或清空，两个数据域相互独立。',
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
Copy-Payload "$projectRoot\docs\final-field-acceptance.md" '现场验收清单.md'
Assert-LumiPackage $outputDir $files $cert $version $signedHash

$zipName = if($RuntimeTarget -eq 'electron45'){"Lumi-Music-v$version-agent-performance-lab-final-agent-electron45-eval.zip"}else{"Lumi-Music-v$version-agent-performance-lab-final-agent-preview.zip"}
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
