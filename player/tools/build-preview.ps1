param([string]$ElectronDist = "")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
if(!$ElectronDist){$ElectronDist=Join-Path $root "node_modules\electron\dist"}
$runtime = (Resolve-Path -LiteralPath $ElectronDist).Path
$pkg = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
$version = $pkg.version
if ($version -ne '2.1.0') { throw 'This independent preview script is for 2.1.0 only' }
$dist = Join-Path $root 'dist'
$folderName = 'Lumi Music 2.1 Preview'
$zipName = 'Lumi-Music-v2.1.0-win-preview.zip'
$targetDir = Join-Path $dist $folderName
$targetZip = Join-Path $dist $zipName
if ((Test-Path -LiteralPath $targetDir) -or (Test-Path -LiteralPath $targetZip)) { throw 'Existing experience package retained. No overwrite.' }
$stage = Join-Path $root ('.agent-progress\preview-build-' + [guid]::NewGuid().ToString('n'))
$appDir = Join-Path $stage $folderName
[IO.Directory]::CreateDirectory($appDir) | Out-Null
$files = @{}
function Copy-Payload([string]$source,[string]$name) {
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing payload: $name" }
  $target = Join-Path $appDir $name
  [IO.Directory]::CreateDirectory((Split-Path -Parent $target)) | Out-Null
  $hash = (Get-FileHash -LiteralPath $source).Hash
  Copy-Item -LiteralPath $source -Destination $target
  if ((Get-FileHash -LiteralPath $target).Hash -ne $hash) { throw "Copy verification failed: $name" }
  $files[$name]=$hash
}
$exeHash = '8D205E25B40DA3ADA4A08C92F32BFBD8E8D38EDB4BFE443DEEA77FC9DE685BAC'
$exeName = 'Lumi Music 2.1 Preview.exe'
Copy-Payload (Join-Path $runtime 'electron.exe') $exeName
if ($files[$exeName] -ne $exeHash) { throw 'Unexpected original Electron executable' }
foreach ($item in Get-ChildItem -LiteralPath $runtime -File -Force | Where-Object Name -ne 'electron.exe') { Copy-Payload $item.FullName $item.Name }
foreach ($item in Get-ChildItem -LiteralPath (Join-Path $runtime 'locales') -File -Force) { Copy-Payload $item.FullName "locales\$($item.Name)" }
[string[]]$rows = foreach($name in $files.Keys) {
  if($name -eq $exeName) { "electron.exe $exeHash" } else { "$name $($files[$name])" }
}
[Array]::Sort($rows,[StringComparer]::Ordinal)
$sha=[Security.Cryptography.SHA256]::Create()
try{$manifest=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($rows -join "`n")))).Replace('-','')}finally{$sha.Dispose()}
if($manifest -ne '87D8DD0AD6653D58142D2C8A6130C0DB66977FABC041B12AA911861FBD4BBB63'){throw 'Runtime files differ from pinned Electron 37.10.3'}
Write-Host 'Pinned Electron runtime verified; executable remains unmodified.'
$tracked = git -C $root ls-files -- lib renderer assets ':!assets/preview'
if ($LASTEXITCODE -ne 0) {throw 'Cannot enumerate tracked resources'}
$required=@('renderer/index.html','renderer/app.js','renderer/pet.html','renderer/material-theme.js','renderer/product-forms.js','renderer/voice-input.js','lib/agent-tools.js','lib/agent-memory.js','lib/agent-tasks.js','lib/agent-voice.js','lib/profile-path.js')
foreach($item in $required){if($tracked -notcontains $item){throw "Missing required: $item"}}
foreach($item in $tracked+@('main.js','preload.js','package.json','tools/fullscreen-watch.ps1')){
  $name=$item.Replace('/','\')
  if($name -notmatch '^(lib\\[\w-]+\.js|renderer\\[\w-]+\.(js|css|html)|assets\\(covers\\demo-\d+\.svg|icon(-64)?\.png|tray\.png|icon\.ico)|main\.js|preload\.js|package\.json|tools\\fullscreen-watch\.ps1)$'){throw "Unexpected payload: $name"}
  Copy-Payload (Join-Path $root $name) "resources\app\$name"
}
$readme=@(
  'Lumi Music 2.1.0 独立开发体验版（Windows）',
  '解压完整 ZIP，直接双击 Lumi Music 2.1 Preview.exe。',
  '这是开发体验包，保留原 Electron 运行时，未使用 Lumi 证书完成正式品牌签名；不替换正式 2.0。',
  '默认使用独立的 Lumi Music 2.1 用户数据目录，不迁移或覆盖旧版曲库/设置/密钥。',
  '',
  '体验：音乐空间/工作台/AI桌宠；四种玻璃材质、原有八套配色；本地真实音乐指令与查询。',
  '记忆：记住我喜欢爵士乐 / 查看记忆 / 忘记：我喜欢爵士乐。',
  '提醒：10分钟后提醒我喝水 / 查看提醒 / 取消提醒：喝水。程序退出时不通知，下次打开处理到期。',
  '语音：默认关闭；配置支持转写的 OpenAI 或自定义服务后，手动录音并确认转写，结果先进入可编辑输入框。可能发生服务 API 费用。',
  '真实麦克风与外部 ASR 尚未现场验收；系统 Acrylic 可见桌面效果随 Windows 配置而变化。',
  '如需回到 2.0，退出体验版后打开原来的 2.0，无需卸载或改动旧目录。'
)
$readmePath=Join-Path $appDir '体验说明.txt'
Set-Content -LiteralPath $readmePath -Value $readme -Encoding UTF8
$files['体验说明.txt']=(Get-FileHash -LiteralPath $readmePath).Hash
function Verify-Payload([string]$directory){
  $all=@(Get-ChildItem -LiteralPath $directory -File -Recurse -Force)
  if($all.Count-ne $files.Count){throw 'Unexpected file count'}
  foreach($file in $all){
    $key=$file.FullName.Substring($directory.Length+1)
    if(!$files.ContainsKey($key)-or (Get-FileHash -LiteralPath $file.FullName).Hash-ne $files[$key]){throw "Unexpected payload: $key"}
  }
  $actual=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $directory 'resources\app\package.json')|ConvertFrom-Json
  if($actual.version-ne '2.1.0'-or $actual.main-ne 'main.js'){throw 'App metadata mismatch'}
  Write-Host "Verified $($all.Count) files and version $($actual.version)"
}
Verify-Payload $appDir
$zip=Join-Path $stage $zipName
[IO.Compression.ZipFile]::CreateFromDirectory($appDir,$zip,'Optimal',$true,[Text.Encoding]::UTF8)
$unpacked=Join-Path $stage 'unpacked'
[IO.Compression.ZipFile]::ExtractToDirectory($zip,$unpacked,[Text.Encoding]::UTF8)
Verify-Payload (Join-Path $unpacked $folderName)
# Copy only after verifying both the staged directory and extracted ZIP.
[IO.Directory]::CreateDirectory($dist)|Out-Null
Copy-Item -LiteralPath $appDir -Destination $targetDir -Recurse
Copy-Item -LiteralPath $zip -Destination $targetZip
Verify-Payload $targetDir
if((Get-FileHash -LiteralPath $zip).Hash-ne (Get-FileHash -LiteralPath $targetZip).Hash){throw 'Archive copy verification failed'}
Write-Host "Verified archive: $targetZip"
Write-Host "SHA256: $((Get-FileHash -LiteralPath $targetZip).Hash)"
Write-Host "Bytes: $((Get-Item -LiteralPath $targetZip).Length)"
Write-Host "Extracted QA copy: $(Join-Path $unpacked $folderName)"
