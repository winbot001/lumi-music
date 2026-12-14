# Windows PowerShell 5.1. Only the public certificate identity is configured.
function Get-LumiSigner {
  $id = $env:LUMI_SIGN_THUMBPRINT
  if (!$id) { $id = '5CA578D1DB4DEE8E1646D2EA7A5084465FBD76BC' }
  if ($id -notmatch '^[0-9a-fA-F]{40}$') { throw 'Invalid LUMI_SIGN_THUMBPRINT' }
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Thumbprint -eq $id -and $_.HasPrivateKey }
  if (!$cert -or $cert.NotAfter -le (Get-Date) -or $cert.NotBefore -gt (Get-Date)) {
    throw 'Missing or expired code signing certificate with private key in CurrentUser\My. Set LUMI_SIGN_THUMBPRINT.'
  }
  if (!$env:LUMI_SIGN_THUMBPRINT -and $cert.Subject -ne 'CN=Lumi Music Self-Signed, O=Lumi') {
    throw 'Unexpected default signing identity'
  }
  return $cert
}

function Assert-LumiExe($File, $Cert, $Version, $ExpectedHash) {
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $Cert.Thumbprint -or
      $signature.SignerCertificate.Subject -ne $Cert.Subject) {
    throw "Invalid Authenticode signature or signer on $File ($($signature.Status))"
  }
  $metadata = (Get-Item -LiteralPath $File).VersionInfo
  if ($metadata.ProductName -ne 'Lumi Music' -or $metadata.ProductVersion -ne $Version) {
    throw "Wrong product or version on $File"
  }
  if ((Get-FileHash -LiteralPath $File).Hash -ne $ExpectedHash) { throw "Signed file changed: $File" }
  Write-Host "Valid $($Cert.Subject) $($Cert.Thumbprint) SHA256 $ExpectedHash"
}

function Write-LumiShortcut($File) {
  # Explorer requires a PIDL before it resolves RelativePath. Generate a missing
  # target under Program Files so the PIDL never points at the build machine.
  $shell = New-Object -ComObject WScript.Shell
  $stub = $shell.CreateShortcut($File)
  $stub.TargetPath = "C:\Program Files\$([guid]::NewGuid())\Lumi Music.exe"
  $stub.Save()
  $bytes = [IO.File]::ReadAllBytes($File)
  if (!($bytes[20] -band 1)) { throw 'Missing Shell Link IDList' }
  $idSize = [BitConverter]::ToUInt16($bytes, 76)
  # MS-SHLLINK 2.1-2.4: IDList, Unicode RelativePath and IconLocation only.
  $writer = [IO.BinaryWriter]::new([IO.File]::Create($File), [Text.Encoding]::Unicode)
  try {
    $writer.Write([int]76)
    $writer.Write(([guid]'00021401-0000-0000-c000-000000000046').ToByteArray())
    $writer.Write([int]0xC9)
    $writer.Write([byte[]]::new(36))
    $writer.Write([int]1)
    $writer.Write([byte[]]::new(12))
    $writer.Write($bytes, 76, $idSize + 2)
    foreach ($value in @('.\Lumi Music.exe', '.\resources\app\assets\icon.ico')) {
      $writer.Write([uint16]$value.Length)
      $writer.Write($value.ToCharArray())
    }
    $writer.Write([int]0)
  } finally { $writer.Dispose() }
}

function Assert-LumiPackage($Directory, $Files, $Cert, $Version, $SignedHash) {
  $exe = Join-Path $Directory 'Lumi Music.exe'
  Assert-LumiExe $exe $Cert $Version $SignedHash
  $actual = @(Get-ChildItem -LiteralPath $Directory -File -Recurse -Force)
  if ($actual.Count -ne $Files.Count) { throw "Unexpected file count in $Directory" }
  foreach ($file in $actual) {
    $name = $file.FullName.Substring($Directory.Length + 1)
    if (!$Files.ContainsKey($name) -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne $Files[$name]) {
      throw "Unexpected or modified package file: $name"
    }
  }
  $link = (New-Object -ComObject Shell.Application).Namespace($Directory).ParseName('启动 Lumi Music.lnk').GetLink
  $link.Resolve(57) # No UI, update, search or tracking.
  $icon = ''
  $index = $link.GetIconLocation([ref]$icon)
  if ($link.Path -ne $exe -or $link.Arguments -or $index -ne 0 -or $icon -ne '.\resources\app\assets\icon.ico') {
    throw "Invalid portable link: $($link.Path) / $icon"
  }
  $app = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $Directory 'resources\app\package.json') | ConvertFrom-Json
  if ($app.productName -ne 'Lumi Music' -or $app.version -ne $Version -or $app.main -ne 'main.js') {
    throw 'Wrong packaged application metadata'
  }
  Write-Host "Verified $($actual.Count) files, shortcut and app $Version in $Directory"
}
