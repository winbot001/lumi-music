# SPDX-License-Identifier: MIT
# Run with Windows PowerShell 5.1, x64. SAPI writes only to temporary WAV files.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$temp=Join-Path ([IO.Path]::GetTempPath()) ('lumi-asr-'+[guid]::NewGuid().ToString('N'))
$prior=$env:LUMI_ASR_FIXTURES
$speech=@{
    'wake'='你好露米。'
    'wake2'='你好，露米。'
    'pause'='暂停播放。'
    'next'='下一首。'
    'test'='今天晚上我想听一些轻松的音乐。'
    'negative'='你好小明，明天上午开会。'
    'combo'='你好露米。暂停播放。'
}
Add-Type -AssemblyName System.Speech
$voice=New-Object System.Speech.Synthesis.SpeechSynthesizer
[void][IO.Directory]::CreateDirectory($temp)
try {
    $fmt=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
    $cn=@($voice.GetInstalledVoices() | Where-Object {$_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN'})
    if(!$cn.Count){throw 'No Chinese SAPI voice. Use the embedded Python to run silence tests only.'}
    $voice.SelectVoice($cn[0].VoiceInfo.Name)
    foreach($key in $speech.Keys){
        $voice.SetOutputToWaveFile((Join-Path $temp "$key.wav"),$fmt)
        $voice.Speak($speech[$key])
        $voice.SetOutputToNull()
    }
    $env:LUMI_ASR_FIXTURES=$temp
    & "$root\runtime\python.exe" -I -B -u "$root\engine\test_recognition.py"
    if($LASTEXITCODE){throw 'Recognition tests failed'}
    node "$root/tools/voice-smoke.cjs" $root (Join-Path $temp 'combo.wav')
    if($LASTEXITCODE){throw 'Node speech pipeline failed'}
} finally {
    $voice.Dispose()
    $env:LUMI_ASR_FIXTURES=$prior
    foreach($key in $speech.Keys){
        [IO.File]::Delete((Join-Path $temp "$key.wav"))
    }
    [IO.Directory]::Delete($temp)
}
