param([ValidateSet('probe','recognize')][string]$Mode='probe',[ValidateSet('zh-Hans-CN','en-US')][string]$Language='zh-Hans-CN')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Reply($Ok,$Reason,$Text='',$Lang='',$Truncated=$false,$Languages=@()){
 [pscustomobject]@{ok=$Ok;reason=$Reason;text=$Text;language=$Lang;truncated=$Truncated;languages=@($Languages)}|ConvertTo-Json -Depth 4 -Compress
}
try {
 Add-Type -AssemblyName System.Runtime.WindowsRuntime
 $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
 $available=@([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages|ForEach-Object {$_.LanguageTag})
 $supported=@($available|Where-Object {$_ -in @('zh-Hans-CN','en-US')})
 if($Mode -eq 'probe'){Reply ($supported.Count -gt 0) 'probe' '' '' $false $supported;exit}
 if($available -notcontains $Language){Reply $false 'language-unavailable';exit}
 $null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
 $null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $null=[Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.BitmapPixelFormat,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.BitmapAlphaMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
 $null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
 $asTask=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'}|Select-Object -First 1
 if(!$asTask){throw 'async-unavailable'}
 function AwaitOp($Operation,[Type]$ResultType){
  $task=$asTask.MakeGenericMethod($ResultType).Invoke($null,@($Operation))
  if(!$task.Wait(6000)){throw 'timeout'}
  return $task.Result
 }
 $memory=[IO.MemoryStream]::new()
 $streamIn=[Console]::OpenStandardInput();$buffer=[byte[]]::new(32768)
 while(($count=$streamIn.Read($buffer,0,$buffer.Length)) -gt 0){if($memory.Length+$count -gt 3000000){Reply $false 'invalid-image';exit};$memory.Write($buffer,0,$count)}
 $bytes=$memory.ToArray();$memory.Dispose()
 if($bytes.Length -lt 33){Reply $false 'invalid-image';exit}
 $sig=[byte[]](137,80,78,71,13,10,26,10)
 for($i=0;$i -lt 8;$i++){if($bytes[$i] -ne $sig[$i]){Reply $false 'invalid-image';exit}}
 if([Text.Encoding]::ASCII.GetString($bytes,12,4) -cne 'IHDR' -or $bytes[8] -ne 0 -or $bytes[9] -ne 0 -or $bytes[10] -ne 0 -or $bytes[11] -ne 13){Reply $false 'invalid-image';exit}
 $width=([int64]$bytes[16]*16777216)+([int64]$bytes[17]*65536)+([int64]$bytes[18]*256)+$bytes[19]
 $height=([int64]$bytes[20]*16777216)+([int64]$bytes[21]*65536)+([int64]$bytes[22]*256)+$bytes[23]
 if($width -lt 1 -or $height -lt 1 -or $width -gt 1280 -or $height -gt 1280){Reply $false 'invalid-image';exit}
 $stream=$null;$writer=$null;$bitmap=$null
 try{
  $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  $writer=[Windows.Storage.Streams.DataWriter]::new($stream.GetOutputStreamAt(0))
  $writer.WriteBytes($bytes);[void](AwaitOp ($writer.StoreAsync()) ([uint32]));[void]$writer.DetachStream();$writer.Dispose();$writer=$null
  $stream.Seek(0)
  $decoder=AwaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  if($decoder.PixelWidth -ne $width -or $decoder.PixelHeight -ne $height){Reply $false 'invalid-image';exit}
  $bitmap=AwaitOp ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($Language))
  if(!$engine){Reply $false 'language-unavailable';exit}
  $result=AwaitOp ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines=@($result.Lines|ForEach-Object {$_.Text})
  $text=($lines -join [Environment]::NewLine) -replace '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]',''
  $truncated=$lines.Count -gt 120 -or $text.Length -gt 4000
  if($lines.Count -gt 120){$text=($lines|Select-Object -First 120) -join [Environment]::NewLine}
  if($text.Length -gt 4000){$text=$text.Substring(0,4000)}
  Reply $true $(if([string]::IsNullOrWhiteSpace($text)){'no-text'}else{'recognized'}) $text $Language $truncated
 }finally{if($bitmap){$bitmap.Dispose()};if($writer){$writer.Dispose()};if($stream){$stream.Dispose()};[Array]::Clear($bytes,0,$bytes.Length)}
}catch{Reply $false 'ocr-unavailable'}
