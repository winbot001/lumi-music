# SPDX-License-Identifier: MIT
# Copy fresh wheel contents into a self-contained embedded interpreter.
param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Dest)
$ErrorActionPreference='Stop'
$src=(Resolve-Path -LiteralPath $Source).Path
$root=[IO.Path]::GetFullPath($Dest)
if (Test-Path -LiteralPath $root) { throw 'Refusing to overwrite an installed environment' }
[void][IO.Directory]::CreateDirectory($root)
$excluded='(^|/)(__pycache__|bin|tests|test)(/|$)|\.pyc$|\.pyo$|\.lib$|\.pdb$|\.whl$|^\.lock$|^torch/include/|^einops(-[^/]+\.dist-info)?/|^setuptools/(cli|gui)(-[^/]+)?\.exe$'
foreach($f in [IO.Directory]::EnumerateFiles($src,'*',[IO.SearchOption]::AllDirectories)){
  $rel=[IO.Path]::GetRelativePath($src,$f).Replace('\','/')
  if ($rel -match $excluded -and $rel -notmatch '/(NOTICE|LICENSE|COPYING|AUTHORS)') { continue }
  if ($rel -match '\.\./' -or [IO.Path]::IsPathRooted($rel)) { throw 'Unexpected absolute path' }
  if ([IO.File]::GetAttributes($f) -band [IO.FileAttributes]::ReparsePoint) {throw 'Rejected redirect'}
  $out=[IO.Path]::Combine($root,$rel)
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out))
  [IO.File]::Copy($f,$out,$false)
}
