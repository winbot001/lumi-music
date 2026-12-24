param([Parameter(Mandatory=$true)][ValidateSet('probe','transcribe')][string]$Mode)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Reply($Ok,$Reason,$Text=''){
  [pscustomobject]@{ok=$Ok;reason=$Reason;text=$Text;culture='zh-CN'}|ConvertTo-Json -Compress
}
$engine=$null;$memory=$null
try{
  Add-Type -AssemblyName System.Speech
  $info=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object {$_.Culture.Name -eq 'zh-CN'}|Select-Object -First 1
  if(!$info){Reply $false 'local-recognizer-unavailable';exit}
  $engine=New-Object System.Speech.Recognition.SpeechRecognitionEngine($info.Id)
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  if($Mode -eq 'probe'){Reply $true 'local-recognizer-ready';exit}
  # Only a user-confirmed bounded PCM recording on stdin; never set microphone input.
  $inputStream=[Console]::OpenStandardInput();$memory=New-Object IO.MemoryStream;$buf=New-Object byte[] 8192
  while(($n=$inputStream.Read($buf,0,$buf.Length)) -gt 0){if($memory.Length+$n -gt 960044){Reply $false 'invalid-audio';exit};$memory.Write($buf,0,$n)}
  if($memory.Length -le 44){Reply $false 'invalid-audio';exit}
  $bytes=$memory.ToArray()
  if([Text.Encoding]::ASCII.GetString($bytes,0,4) -cne 'RIFF' -or [Text.Encoding]::ASCII.GetString($bytes,8,4) -cne 'WAVE' -or [Text.Encoding]::ASCII.GetString($bytes,12,4) -cne 'fmt ' -or [Text.Encoding]::ASCII.GetString($bytes,36,4) -cne 'data' -or [BitConverter]::ToUInt32($bytes,16) -ne 16 -or [BitConverter]::ToUInt16($bytes,20) -ne 1 -or [BitConverter]::ToUInt16($bytes,22) -ne 1 -or [BitConverter]::ToUInt32($bytes,24) -ne 16000 -or [BitConverter]::ToUInt32($bytes,28) -ne 32000 -or [BitConverter]::ToUInt16($bytes,32) -ne 2 -or [BitConverter]::ToUInt16($bytes,34) -ne 16 -or [BitConverter]::ToUInt32($bytes,40) -ne ($bytes.Length-44) -or [BitConverter]::ToUInt32($bytes,4) -ne ($bytes.Length-8) -or ($bytes.Length-44)%2 -ne 0){Reply $false 'invalid-audio';exit}
  $memory.Position=0;$engine.SetInputToWaveStream($memory)
  $parts=New-Object 'Collections.Generic.List[string]'
  for($i=0;$i -lt 8;$i++){$r=$engine.Recognize([TimeSpan]::FromSeconds(8));if($null -eq $r){break};if($r.Text){$parts.Add($r.Text)}}
  $text=($parts -join ' ').Trim()
  if(!$text){Reply $false 'empty-transcript';exit}
  Reply $true 'completed' $text.Substring(0,[Math]::Min(220,$text.Length))
}catch{Reply $false 'local-transcription-unavailable'}finally{if($engine){$engine.Dispose()};if($memory){$memory.Dispose()}}