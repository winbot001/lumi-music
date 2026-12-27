# Build the QA copy only. Use fresh profiles in the workspace progress directory.
[CmdletBinding()]
param([ValidateRange(0,10)][int]$SilentRuns=3)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$logs = Join-Path (Split-Path -Parent (Split-Path -Parent $project)) '.agent-progress'
$qa = Join-Path $logs 'lumi30-motion-check'
$exe = Join-Path $qa 'Lumi Music.exe'
$session = Join-Path $logs ('lumi30-motion-ui-' + [guid]::NewGuid().ToString('N').Substring(0,10))
New-Item -ItemType Directory -Path $session | Out-Null
Write-Output "Logs $session"
node (Join-Path $PSScriptRoot 'build-motion.cjs') --probe
if ($LASTEXITCODE -ne 0) { throw 'Could not prepare QA resources' }
$previous = @($env:LUMI_USER_DATA_DIR, $env:LUMI_MOTION_GALLERY, $env:LUMI_MOTION_SILENCE)
try {
    $env:LUMI_MOTION_GALLERY = (Resolve-Path -LiteralPath (Join-Path $project 'preview\motion.html')).Path
    for ($i=0; $i -le $SilentRuns; $i++) {
        $name = if ($i -eq 0) { 'ui' } else { "silent-$i" }
        $expected = if ($i -eq 0) { 51 } else { 14 }
        $env:LUMI_USER_DATA_DIR = Join-Path $session $name
        $env:LUMI_MOTION_SILENCE = if ($i -gt 0) { '1' } else { '0' }
        New-Item -ItemType Directory -Path $env:LUMI_USER_DATA_DIR | Out-Null
        $out = Join-Path $session "$name.out"
        $err = Join-Path $session "$name.err"
        $process = Start-Process -FilePath $exe -WorkingDirectory $qa -ArgumentList '--snapshot' -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
        if (!$process.WaitForExit(85000)) { throw "Timed out on $name. Check $err" }
        if ($process.ExitCode -ne 0) {
            Get-Content -LiteralPath $out,$err | Select-Object -Last 14
            throw "Failed on $name ($($process.ExitCode))"
        }
        $result = Get-Content -Raw -LiteralPath (Join-Path $env:LUMI_USER_DATA_DIR 'checks.json') | ConvertFrom-Json
        $checks = @($result.checks.psobject.Properties)
        if ($checks.Count -ne $expected -or ($checks | Where-Object { $_.Value -ne $true })) { throw "Incomplete checks for $name" }
        Write-Output "PASS $name $expected/$expected"
    }
} finally {
    $env:LUMI_USER_DATA_DIR = $previous[0]
    $env:LUMI_MOTION_GALLERY = $previous[1]
    $env:LUMI_MOTION_SILENCE = $previous[2]
}
