# SPDX-License-Identifier: MIT
# Windows x64, PowerShell 7.4+. Build-time only. Never launched by the player.
[CmdletBinding()]
param(
    [string]$Root=(Split-Path -Parent $PSScriptRoot),
    [string]$Cache=(Join-Path ([IO.Path]::GetTempPath()) 'Lumi-3.1-cosy-cache'),
    [switch]$Offline,
    [switch]$VerifyOnly
)
$ErrorActionPreference='Stop'
$Root=[IO.Path]::GetFullPath($Root,$pwd.Path)
$Cache=[IO.Path]::GetFullPath($Cache,$pwd.Path)
$hashes=@{}
foreach($line in Get-Content -LiteralPath "$PSScriptRoot/voice-runtime.sha256"){
    if($line -cmatch '^([a-f0-9]{64})  ((?:models/cosyvoice|cosy-runtime)/.+)$'){
        $hashes[$Matches[2]]=$Matches[1]
    }
}
if($hashes.Count -lt 10){throw 'Missing voice asset lock'}
function Assert-CosyHash([string]$File,[string]$Expected){
    if($Expected -notmatch '^[a-f0-9]{64}$'){throw 'Missing digest'}
    $stream=[IO.File]::OpenRead($File)
    try{$actual=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))}
    finally{$stream.Dispose()}
    if($actual -ne $Expected){throw "Unexpected digest for $File"}
}
function Test-CosyBuild([string]$Folder){
    $count=0
    foreach($sub in 'cosy-runtime','models/cosyvoice'){
        $dir=Join-Path $Folder $sub
        foreach($file in [IO.Directory]::EnumerateFiles($dir,'*',[IO.SearchOption]::AllDirectories)){
            if([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link'}
            $name=[IO.Path]::GetRelativePath($Folder,$file).Replace('\','/')
            Assert-CosyHash $file $hashes[$name]
            $count++
        }
    }
    if($count -ne $hashes.Count){throw 'Voice asset inventory differs from review'}
    & "$Folder/cosy-runtime/python.exe" -I -B -c "import torch,tiktoken,numpy,sys;assert sys.version_info[:3]==(3,12,10) and torch.__version__=='2.7.1+cpu' and numpy.__version__=='1.26.4' and tiktoken.__version__=='0.9.0'"
    if($LASTEXITCODE){throw 'Embedded CPU runtime import failed'}
    Write-Output "Verified $count offline speech assets"
}
if($VerifyOnly){Test-CosyBuild $Root;return}
foreach($dir in 'cosy-runtime','models/cosyvoice'){
    if(Test-Path -LiteralPath (Join-Path $Root $dir)){throw "Choose an empty destination for $dir"}
}
$download=Join-Path $Cache 'cosy-assets'
[void][IO.Directory]::CreateDirectory($download)
function Get-CosyAsset($Name,$Digest,[string[]]$Links){
    $file=Join-Path $download $Name
    if(!(Test-Path -LiteralPath $file)){
        if($Offline){throw "Offline cache missing $Name"}
        foreach($url in $Links){
            $part=$file+'.'+[guid]::NewGuid().ToString('N')
            try{
                Write-Host "Fetching $Name"
                Invoke-WebRequest -Uri $url -OutFile $part -TimeoutSec 900 -MaximumRetryCount 1
                Assert-CosyHash $part $Digest
                [IO.File]::Move($part,$file)
                break
            }catch{
                if($url -eq $Links[-1]){throw}
                Write-Warning "Retrying $Name on the other official host"
            }
        }
    }
    Assert-CosyHash $file $Digest
    return $file
}
$build='cosy-build-'+[guid]::NewGuid().ToString('N')
$stage=Join-Path $Root $build
$rt=Join-Path $stage 'cosy-runtime'
$models=Join-Path $stage 'models/cosyvoice'
[void][IO.Directory]::CreateDirectory($models)
$zip=Get-CosyAsset 'python312.zip' '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3' @('https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip')
[IO.Compression.ZipFile]::ExtractToDirectory($zip,$rt)
Set-Content -LiteralPath "$rt/python312._pth" -Encoding ascii -Value @('python312.zip','.','Lib/site-packages','../engine','import site')
$wheels=Join-Path $Cache $build
$params=@('pip','install','--cache-dir',$Cache,'--no-progress','--no-config','--no-managed-python','--no-python-downloads',
    '--target',$wheels,'--python',"$rt/python.exe",'--index','https://download.pytorch.org/whl/cpu',
    '--default-index','https://pypi.org/simple','--index-strategy','unsafe-best-match',
    '--link-mode','copy','--only-binary=:all:','--require-hashes','--no-deps','-r',"$PSScriptRoot/cosy-deps.txt")
if($Offline){$params+='--offline'}
& uv @params
if($LASTEXITCODE){throw 'Failed to install pinned CPU wheels'}
& "$PSScriptRoot/cosy-trim.ps1" -Source $wheels -Dest "$rt/Lib/site-packages"
$site=Join-Path $rt 'Lib/site-packages'
$attribution=[Text.StringBuilder]::new()
$packages=Get-ChildItem -LiteralPath $site -Directory -Filter '*.dist-info'|Sort-Object Name
foreach ($package in $packages){
    if (!(Test-Path -LiteralPath (Join-Path $package.FullName 'METADATA'))) {continue}
    $files=Get-ChildItem -LiteralPath $package.FullName -File -Recurse | Where-Object {$_.Name -match '^(LICENSE|COPYING|NOTICE)(\..+)?$'}|Sort-Object FullName
    foreach($f in $files) {
        $rel=[IO.Path]::GetRelativePath($site,$f.FullName)
        [void]$attribution.AppendLine("### $rel")
        [void]$attribution.AppendLine([IO.File]::ReadAllText($f.FullName))
    }
}
[IO.File]::WriteAllText("$rt/THIRD-PARTY.txt",$attribution.ToString())

# uv's generated bin launchers include the build machine's interpreter path.
# No launcher survives trimming. Preserve the first build's historical RECORD
# lines for those absent entries only. All shipped bytes are verified below.
$legacy=@{}
foreach($row in Get-Content -LiteralPath "$PSScriptRoot/cosy-record.txt"){
    $legacy[$row.Split(',')[0]]=$row
}
foreach($record in Get-ChildItem "$site/*.dist-info/RECORD"){
    $lines=[IO.File]::ReadAllLines($record.FullName)
    $changed=$false
    for($i=0;$i -lt $lines.Length;$i++){
        $file=$lines[$i].Split(',')[0]
        if($file -match '^bin/[^/]+\.exe$'){
            if((Test-Path -LiteralPath "$site/$file") -or !$legacy[$file]){throw 'Unexpected launcher'}
            $lines[$i]=$legacy[$file]
            $changed=$true
        }
    }
    if($changed){[IO.File]::WriteAllText($record.FullName,($lines -join [char]10)+[char]10)}
}
$whisper='https://raw.githubusercontent.com/openai/whisper/v20240930'
foreach($name in 'llm.pt','flow.pt','hift.pt','spk2info.pt','LICENSE-APACHE','LICENSE-Whisper','multilingual.tiktoken'){
    $urls=switch($name){
        'LICENSE-APACHE' {'https://raw.githubusercontent.com/FunAudioLLM/CosyVoice/06becc8476ae40d1cb9afe8143e7311e650a301c/LICENSE'}
        'LICENSE-Whisper' {"$whisper/LICENSE"}
        'multilingual.tiktoken' {"$whisper/whisper/assets/multilingual.tiktoken"}
        default {
            "https://www.modelscope.cn/models/iic/CosyVoice-300M-SFT/resolve/master/$name"
            "https://huggingface.co/FunAudioLLM/CosyVoice-300M-SFT/resolve/fbb71de2afe387ed854eebd80b9f3d078c6b9869/$name"
        }
    }
    $asset=Get-CosyAsset $name $hashes["models/cosyvoice/$name"] $urls
    [IO.File]::Copy($asset,"$models/$name")
}
foreach($pair in @(@('runtime',$rt),@('model',$models))){
    $body=[IO.File]::ReadAllText("$PSScriptRoot/cosy-$($pair[0]).notice").Replace([string][char]13,'').TrimEnd()
    [IO.File]::WriteAllText("$($pair[1])/NOTICE.txt",$body+[Environment]::NewLine)
}
Test-CosyBuild $stage
[void][IO.Directory]::CreateDirectory("$Root/models")
[IO.Directory]::Move($models,"$Root/models/cosyvoice")
[IO.Directory]::Move($rt,"$Root/cosy-runtime")
[IO.Directory]::Delete("$stage/models")
[IO.Directory]::Delete($stage)
Write-Output 'Installed local CosyVoice CPU resources. Work files remain in the build cache.'
