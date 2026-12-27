$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Reply([bool]$Ok,[string]$Reason){[pscustomobject]@{ok=$Ok;reason=$Reason}|ConvertTo-Json -Compress}
function Digest([byte[]]$Bytes){$sha=[Security.Cryptography.SHA256]::Create();try{return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}}
function ReadHash([string]$File){
 $stream=[IO.File]::OpenRead($File)
 try{
  $length=$stream.Length;if($length -gt 12000){throw 'file-too-large'}
  $bytes=[byte[]]::new([int]$length);$offset=0
  while($offset -lt $length){$n=$stream.Read($bytes,$offset,[int]$length-$offset);if(!$n){throw 'short-read'};$offset+=$n}
  if($stream.Length -ne $length){throw 'file-changed'}
  return Digest $bytes
 }finally{$stream.Dispose()}
}
function Check-NoReparse([string]$Root,[string]$File){
 $cur=$File
 while($true){
   $item=Get-Item -LiteralPath $cur -Force
   if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'reparse'}
   if($cur -ieq $Root){break}
   $cur=[IO.Path]::GetDirectoryName($cur)
   if(!$cur -or !($cur -ieq $Root -or $cur.StartsWith($Root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase))){throw 'scope'}
 }
}
$tmp=$null;$created=$false;$replaced=$false
try{
 $text=[Console]::In.ReadToEnd()
 if(!$text -or $text.Length -gt 30000){Reply $false 'invalid-input';exit}
 $r=$text|ConvertFrom-Json
 if($r.expectedHash -notmatch '^[0-9a-f]{64}$' -or $r.afterHash -notmatch '^[0-9a-f]{64}$' -or $r.contentBase64.Length -gt 16000){Reply $false 'invalid-input';exit}
 $root=[IO.Path]::GetFullPath([string]$r.root).TrimEnd([IO.Path]::DirectorySeparatorChar)
 $target=[IO.Path]::GetFullPath([string]$r.target)
 if(!$root -or !$target.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetExtension($target) -notin @('.txt','.md')){Reply $false 'invalid-scope';exit}
 Check-NoReparse $root $target
 $old=Get-Item -LiteralPath $target -Force
 if($old.PSIsContainer -or $old.Length -gt 12000 -or ($old.Attributes -band ([IO.FileAttributes]::Encrypted -bor [IO.FileAttributes]::System -bor [IO.FileAttributes]::ReadOnly -bor [IO.FileAttributes]::Hidden))){Reply $false 'invalid-file';exit}
 $bytes=[Convert]::FromBase64String([string]$r.contentBase64)
 if($bytes.Length -gt 12000 -or (Digest $bytes) -cne $r.afterHash -or (ReadHash $target) -cne $r.expectedHash){Reply $false 'file-changed';exit}
 # Preserve the original DACL before writing any temporary contents.
 $security=[IO.File]::GetAccessControl($target,[Security.AccessControl.AccessControlSections]::Access)
 $tmp=[IO.Path]::Combine([IO.Path]::GetDirectoryName($target),'.lumi-edit-'+[guid]::NewGuid().ToString('N')+'.tmp')
 $stream=[IO.FileStream]::new($tmp,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$security)
 $created=$true
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
 Check-NoReparse $root $target
 # Optimistic compare immediately before ReplaceFile. No metadata errors ignored.
 if((ReadHash $target) -cne $r.expectedHash -or (ReadHash $tmp) -cne $r.afterHash){Reply $false 'file-changed';exit}
 [IO.File]::Replace($tmp,$target,[NullString]::Value,$false);$replaced=$true
 if((ReadHash $target) -ceq $r.afterHash){Reply $true 'readback-confirmed'}else{Reply $false 'write-unconfirmed'}
}catch{Reply $false $(if($replaced){'write-unconfirmed'}else{'secure-replace-failed'})}
finally{if($created -and $tmp -and (Test-Path -LiteralPath $tmp)){try{Remove-Item -LiteralPath $tmp -Force -ErrorAction Stop}catch{}}}
