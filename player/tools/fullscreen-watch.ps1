# LumiMusic fullscreen foreground watcher (Phase 7 / P7-3)
#
# Spawned once by main.js when "hide pet in fullscreen apps" is enabled:
#   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File tools/fullscreen-watch.ps1
#
# Samples the foreground window about every 1.2s and prints one compact JSON line
# to stdout only when the handle / geometry / fullscreen verdict changes. Pure
# geometry: desktop, taskbar, child windows and Lumi's own window are excluded
# again on the JS side. Any failure stays silent (silent degradation).
#
# ASCII-only on purpose: Windows PowerShell 5.1 reads .ps1 files as ANSI unless a
# BOM is present, so non-ASCII comments would be mangled on older hosts.

param(
  [int]$ParentPid = 0,
  [int]$IntervalMs = 1200
)

$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class LumiFg {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
}
'@

Add-Type -TypeDefinition $source

$WS_CHILD = 0x40000000
$MONITOR_DEFAULTTONEAREST = 2

function Get-ForegroundSample {
  $hwnd = [LumiFg]::GetForegroundWindow()
  if ($hwnd -eq [IntPtr]::Zero) { return $null }

  $rect = New-Object 'LumiFg+RECT'
  if (-not [LumiFg]::GetWindowRect($hwnd, [ref]$rect)) { return $null }

  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -le 0 -or $height -le 0) { return $null }

  $style = [LumiFg]::GetWindowLong($hwnd, -16)
  if (($style -band $WS_CHILD) -ne 0) { return $null }

  $classSb = New-Object System.Text.StringBuilder 256
  [void][LumiFg]::GetClassNameW($hwnd, $classSb, 256)
  $titleSb = New-Object System.Text.StringBuilder 512
  [void][LumiFg]::GetWindowTextW($hwnd, $titleSb, 512)

  [uint32]$procId = 0
  [void][LumiFg]::GetWindowThreadProcessId($hwnd, [ref]$procId)
  $procName = ''
  try {
    $proc = Get-Process -Id $procId -ErrorAction Stop
    $procName = [string]$proc.ProcessName + '.exe'
  } catch { }

  $monitor = New-Object 'LumiFg+MONITORINFO'
  $monitor.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($monitor)
  $monitorHandle = [LumiFg]::MonitorFromWindow($hwnd, $MONITOR_DEFAULTTONEAREST)
  $monitorOk = [LumiFg]::GetMonitorInfo($monitorHandle, [ref]$monitor)

  $fullscreen = $false
  $monX = 0; $monY = 0; $monW = 0; $monH = 0
  if ($monitorOk) {
    $monX = $monitor.rcMonitor.Left
    $monY = $monitor.rcMonitor.Top
    $monW = $monitor.rcMonitor.Right - $monitor.rcMonitor.Left
    $monH = $monitor.rcMonitor.Bottom - $monitor.rcMonitor.Top
    if ($monW -gt 0 -and $monH -gt 0) {
      $overlapX = [Math]::Min($rect.Right, $monitor.rcMonitor.Right) - [Math]::Max($rect.Left, $monitor.rcMonitor.Left)
      $overlapY = [Math]::Min($rect.Bottom, $monitor.rcMonitor.Bottom) - [Math]::Max($rect.Top, $monitor.rcMonitor.Top)
      if ($overlapX -lt 0) { $overlapX = 0 }
      if ($overlapY -lt 0) { $overlapY = 0 }
      $ratio = ($overlapX * $overlapY) / [double]($monW * $monH)
      if ($ratio -ge 0.995 -and $width -ge 320 -and $height -ge 240) { $fullscreen = $true }
    }
  }

  return [pscustomobject]@{
    hwnd        = $hwnd.ToInt64()
    className   = $classSb.ToString()
    processName = $procName
    title       = $titleSb.ToString()
    fullscreen  = $fullscreen
    window      = [pscustomobject]@{ x = $rect.Left; y = $rect.Top; width = $width; height = $height }
    monitor     = [pscustomobject]@{ x = $monX; y = $monY; width = $monW; height = $monH }
  }
}

if ($IntervalMs -lt 300) { $IntervalMs = 300 }
$lastKey = ''

while ($true) {
  if ($ParentPid -gt 0) {
    $parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
    if (-not $parent) { break }
  }

  $sample = Get-ForegroundSample
  if ($sample) {
    $key = "{0}|{1}|{2}|{3}|{4}|{5}" -f $sample.hwnd, $sample.fullscreen, $sample.window.x, $sample.window.y, $sample.window.width, $sample.window.height
    if ($key -ne $lastKey) {
      $lastKey = $key
      try {
        [Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress -Depth 5))
        [Console]::Out.Flush()
      } catch { }
    }
  }

  Start-Sleep -Milliseconds $IntervalMs
}