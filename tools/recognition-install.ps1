# SPDX-License-Identifier: MIT
# PowerShell 7, Windows x64. Explicit build-time installation only, no global Python.
[CmdletBinding()]
param(
    [string]$Root=(Split-Path -Parent $PSScriptRoot),
    [string]$Cache=(Join-Path ([IO.Path]::GetTempPath()) 'Lumi-3.1-recognition-cache'),
    [switch]$Offline,
    [switch]$VerifyOnly
)
$ErrorActionPreference='Stop'
$Root=[IO.Path]::GetFullPath($Root)
$Cache=[IO.Path]::GetFullPath($Cache)
$kws='https://www.modelscope.cn/models/pkufool/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/resolve'
$kwsRef='f360c3af05b218887669bf03d69d63042a1cd4e6'
$asr='https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models'
$ort='https://raw.githubusercontent.com/microsoft/onnxruntime/v1.28.2'
$voice='sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
$base='https://files.pythonhosted.org/packages'
$items=@(
    # Cache filename, SHA-256, URL, final path or unpacking instruction.
    @('py.zip','4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3','https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip','@python'),
    @('numpy-2.2.6-cp312-cp312-win_amd64.whl','c1f9540be57940698ed329904db803cf7a402f3fc200bfe599334c9bd84a40b2',"$base/36/fa/8c9210162ca1b88529ab76b41ba02d433fd54fecaf6feb70ef9f124683f1/numpy-2.2.6-cp312-cp312-win_amd64.whl",'@wheel'),
    @('sherpa_onnx-2.0.4-cp312-cp312-win_amd64.whl','ede4c032ce527c953138c226e91228ed987c790987b7ac8c11b37da37ef66779',"$base/3a/a0/496e2d83b04c884fe992bcccce93fc586b11769de85df724111fac96cfec/sherpa_onnx-2.0.4-cp312-cp312-win_amd64.whl",'@wheel'),
    @('sherpa_onnx_core-2.0.4-py3-none-win_amd64.whl','c4ae7a06bedc35b52f1278c2dbddd5d33758ae0573a11357bcf87577c8502574',"$base/17/1c/c257f40d17c228c627961f7d65fbb2aa4397c7393cb6779b99eeb32f9947/sherpa_onnx_core-2.0.4-py3-none-win_amd64.whl",'@wheel'),
    @('onnxruntime-LICENSE','2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',"$ort/LICENSE",'runtime/onnxruntime-LICENSE'),
    @('onnxruntime-ThirdPartyNotices.txt','0e07b95f3a8d6230037707c5c4a2b554d12c4cb67369669ac255635528ffcee2',"$ort/ThirdPartyNotices.txt",'runtime/onnxruntime-ThirdPartyNotices.txt'),
    @('sense.tar.bz2','7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',"$asr/$voice.tar.bz2",'@sense'),
    @('MODEL_LICENSE.md','43e61671aac902b3b60ca4f86f66c0e2b682f1326140ff3a7a7f602b184d8f91','https://raw.githubusercontent.com/QwenAudio/SenseVoice/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md','models/sensevoice/MODEL_LICENSE.md'),
    @('silero_vad.onnx','9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',"$asr/silero_vad.onnx",'models/silero/silero_vad.onnx'),
    @('silero-license','2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b','https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE','models/silero/LICENSE'),
    @('kws-origin.md','dd0ec68b5d9ee736f016fc982078bd3cdbccc69057e9910bdd45580992d13367',"$kws/3787015f084cb241dfa0e4ba237703a2d4322d50/README.md",'models/kws/UPSTREAM.md'),
    @('kws-license','cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30','https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.4/LICENSE','models/kws/LICENSE'),
    @('tokens.txt','72316508d9119696145abc6f1f8cdc46287535c34e5ce7e595f845cb1499cf2e',"$kws/c7f531779e2324b104e58899d2d7727ea98e0b19/tokens.txt",'models/kws/tokens.txt'),
    @('encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx','017af32f2c0138f931d05fbc009ee864295e910aff304f77d2f563815fc834fb',"$kws/$kwsRef/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",'models/kws/encoder.int8.onnx'),
    @('decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx','fe53b8d6a07bc5373d1770649025a5a985c8fb3dab70323386a1b73aacba0546',"$kws/$kwsRef/decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",'models/kws/decoder.int8.onnx'),
    @('joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx','431de10b554f134ef8af320feea2db337e641290449a3d3f6cb6e5f5fd2c9c3d',"$kws/$kwsRef/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",'models/kws/joiner.int8.onnx')
)
function Assert-LumiDigest($File,$Expected){
    if((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Expected){throw "Digest mismatch on $File"}
}
function Test-LumiRecognitionPack([string]$Folder){
    foreach($item in $items){
        if(!$item[3].StartsWith('@')){Assert-LumiDigest (Join-Path $Folder $item[3]) $item[1]}
    }
    Assert-LumiDigest "$Folder/models/sensevoice/model.int8.onnx" 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'
    Assert-LumiDigest "$Folder/models/sensevoice/tokens.txt" 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
    if((Get-Content -Raw -Encoding utf8 "$Folder/models/kws/keywords.txt").Trim() -ne 'n ǐ h ǎo l ù m ǐ @你好露米'){throw 'Wake phrase mismatch'}
    & "$Folder/runtime/python.exe" -I -B -c "import numpy,sherpa_onnx,sys;assert sys.version_info[:3]==(3,12,10) and numpy.__version__=='2.2.6' and sherpa_onnx.__version__=='2.0.4'"
    if($LASTEXITCODE){throw 'Embedded CPU runtime failed to import'}
}
if($VerifyOnly){Test-LumiRecognitionPack $Root;Write-Output 'Offline recognition pack OK';return}
$dirs='runtime','models/kws','models/silero','models/sensevoice'
foreach($dir in $dirs){
    $final=Join-Path $Root $dir
    if((Test-Path -LiteralPath $final) -and (Get-ChildItem -LiteralPath $final -Force | Select-Object -First 1)){
        throw "Install to an empty target. Already populated $final"
    }
}
[void][IO.Directory]::CreateDirectory($Cache)
[void][IO.Directory]::CreateDirectory($Root)
$stage=Join-Path $Root ('recognition-staging-'+[guid]::NewGuid().ToString('N'))
foreach($dir in $dirs){[void][IO.Directory]::CreateDirectory((Join-Path $stage $dir))}
foreach($item in $items){
    $name,$expected,$url,$target=$item
    $file=Join-Path $Cache $name
    if(!(Test-Path -LiteralPath $file)){
        if($Offline){throw "Offline cache missing $name"}
        Write-Output "Fetching $name"
        $tmp=$file+'.'+[guid]::NewGuid().ToString('N')
        Invoke-WebRequest -Uri $url -OutFile $tmp -TimeoutSec 600 -MaximumRetryCount 2
        Assert-LumiDigest $tmp $expected
        [IO.File]::Move($tmp,$file)
    }
    Assert-LumiDigest $file $expected
    switch($target){
        '@python' {[IO.Compression.ZipFile]::ExtractToDirectory($file,"$stage/runtime")}
        '@wheel' {[IO.Compression.ZipFile]::ExtractToDirectory($file,"$stage/runtime/Lib/site-packages")}
        '@sense' {
            tar.exe -xf $file -C "$stage/models/sensevoice" --strip-components 1 "$voice/model.int8.onnx" "$voice/tokens.txt" "$voice/LICENSE"
            if($LASTEXITCODE){throw 'SenseVoiceSmall archive extraction failed'}
        }
        default {[IO.File]::Copy($file,(Join-Path $stage $target))}
    }
}
Set-Content "$stage/models/kws/keywords.txt" -Value 'n ǐ h ǎo l ù m ǐ @你好露米' -Encoding utf8
Set-Content "$stage/runtime/python312._pth" -Value @('python312.zip','.','Lib/site-packages','../engine') -Encoding ascii
Test-LumiRecognitionPack $stage
foreach($dir in $dirs){
    $final=Join-Path $Root $dir
    [void][IO.Directory]::CreateDirectory($final)
    foreach($item in Get-ChildItem -LiteralPath (Join-Path $stage $dir) -Force){
        Move-Item -LiteralPath $item.FullName -Destination $final
    }
    [IO.Directory]::Delete((Join-Path $stage $dir))
}
[IO.Directory]::Delete((Join-Path $stage 'models'))
[IO.Directory]::Delete($stage)
Test-LumiRecognitionPack $Root
Write-Output 'Installed and verified local recognition pack'
