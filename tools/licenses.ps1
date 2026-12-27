# Generate Rust attribution from the exact resolved graph. No personal paths.
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  $metadata = cargo metadata --offline --locked --format-version 1 | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) {throw 'Fetch locked dependencies first'}
  $text = [Text.StringBuilder]::new()
  [void]$text.AppendLine('# Lumi Music 3.0 | Rust dependencies')
  foreach ($p in ($metadata.packages | Sort-Object name,version)) {
    if (!$p.source) {
      $dir = Split-Path -Parent $p.manifest_path
      Copy-Item -LiteralPath LICENSE-MIT -Destination $dir -Force
      if ($p.license -eq 'MIT OR Apache-2.0') {Copy-Item -LiteralPath LICENSE-APACHE -Destination $dir -Force}
      elseif ($p.license -ne 'MIT') {throw "Review module license for $($p.name)"}
      continue
    }
    $dir = Split-Path -Parent $p.manifest_path
    $files = @(Get-ChildItem -LiteralPath $dir -File | Where-Object {$_.Name -match '^(LICENSE|COPYING|UNLICENSE|NOTICE)'} | Sort-Object Name)
    if (!$files -or !$p.license) {throw "Missing license for $($p.name)"}
    [void]$text.AppendLine("## $($p.name) $($p.version) | $($p.license)")
    [void]$text.AppendLine("https://crates.io/crates/$($p.name)/$($p.version)")
    foreach ($f in $files) {
      [void]$text.AppendLine("### $($f.Name)")
      [void]$text.AppendLine([IO.File]::ReadAllText($f.FullName))
    }
  }
  Copy-Item -LiteralPath LICENSE-MIT -Destination player -Force
  [IO.File]::WriteAllText((Join-Path $pwd 'THIRD-PARTY-RUST.txt'),$text.ToString().Replace("`r",""))
} finally { Pop-Location }
