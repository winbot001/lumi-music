# Run after npm run build. Exercise failure paths without changing dist.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\portable.ps1"
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath "$root\package.json" | ConvertFrom-Json).version
$cert = Get-LumiSigner
$source = "$root\dist\Lumi Music"
$zip = "$root\dist\Lumi-Music-v$version-win-portable.zip"
$files = @{}
foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File -Force) {
  $name = $file.FullName.Substring($source.Length + 1)
  if ($name -match '(^|\\)(preview|tests?|node_modules|\.agent-progress|state\.json|.*\.(log|pfx|cer|bak))($|\\)') {
    throw "Unexpected release content: $name"
  }
  $files[$name] = (Get-FileHash -LiteralPath $file.FullName).Hash
}
foreach ($name in @('使用说明.txt','resources\app\assets\icon.ico','resources\app\tools\fullscreen-watch.ps1',
    'resources\app\renderer\index.html','resources\app\renderer\pet.html','resources\app\renderer\lyrics.html')) {
  if (!$files[$name]) { throw "Missing $name" }
}
$hash = $files['Lumi Music.exe']
Assert-LumiPackage $source $files $cert $version $hash
Add-Type -AssemblyName System.IO.Compression.FileSystem
$test = Join-Path $root ('.agent-progress\test-portable-' + [guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $test, [Text.Encoding]::UTF8)
$dir = Join-Path $test 'Lumi Music'
Assert-LumiPackage $dir $files $cert $version $hash

function Expect-Rejection([scriptblock]$Check, $Message) {
  try { & $Check }
  catch {
    if ($_.Exception.Message -notlike "$Message*") { throw }
    Write-Host "Rejected: $Message"
    return
  }
  throw "Expected rejection: $Message"
}
$exe = Join-Path $dir 'Lumi Music.exe'
Expect-Rejection { Assert-LumiExe $exe $cert $version ('0' * 64) } 'Signed file changed'
Set-Content -LiteralPath "$dir\state.json" -Value '{}'
Expect-Rejection { Assert-LumiPackage $dir $files $cert $version $hash } 'Unexpected file count'
function Set-TestByte($Value) {
  $stream = [IO.File]::Open($exe, 'Open', 'ReadWrite')
  try {
    $stream.Position = 64 # DOS stub, covered by Authenticode
    $original = $stream.ReadByte()
    $stream.Position = 64
    if ($null -eq $Value) { $Value = $original -bxor 1 }
    $stream.WriteByte($Value)
    return $original
  } finally { $stream.Dispose() }
}
$original = Set-TestByte $null
try {
  Expect-Rejection { Assert-LumiExe $exe $cert $version (Get-FileHash -LiteralPath $exe).Hash } 'Invalid Authenticode'
} finally {
  Set-TestByte $original | Out-Null
  Remove-Item -LiteralPath "$dir\state.json"
}
Assert-LumiPackage $dir $files $cert $version $hash
