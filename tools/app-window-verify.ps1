param([Parameter(Mandatory=$true)][ValidateSet('notepad','calculator')][string]$App)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
try {
 Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LumiAppVerify {
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);
}
"@
 $names=if($App -eq 'notepad'){@('notepad')}else{@('CalculatorApp','calc')}
 $legacy=Join-Path $env:SystemRoot ('System32\'+$(if($App -eq 'notepad'){'notepad.exe'}else{'calc.exe'}))
 $packagePrefix=if($App -eq 'notepad'){'Microsoft.WindowsNotepad_'}else{'Microsoft.WindowsCalculator_'}
 $winApps=Join-Path $env:ProgramFiles 'WindowsApps'
 $session=(Get-Process -Id $PID).SessionId
 $foreground=[LumiAppVerify]::GetForegroundWindow()
 $windows=@(foreach($p in @(Get-Process -Name $names -ErrorAction SilentlyContinue)){
  try{
   if($p.SessionId -ne $session){continue}
   $file=$p.Path
   if(!$file){continue}
   $packageRoot=(Join-Path $winApps $packagePrefix)
   $valid=$file.Equals($legacy,[StringComparison]::OrdinalIgnoreCase) -or ($file.StartsWith($packageRoot,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($file) -in @('Notepad.exe','CalculatorApp.exe'))
   if(!$valid){continue}
   $hwnd=$p.MainWindowHandle
   if($hwnd -eq [IntPtr]::Zero -or ![LumiAppVerify]::IsWindowVisible($hwnd) -or [LumiAppVerify]::IsIconic($hwnd)){continue}
   [uint32]$owner=0;[void][LumiAppVerify]::GetWindowThreadProcessId($hwnd,[ref]$owner)
   if($owner -ne $p.Id){continue}
   [pscustomobject]@{key=([string]$p.Id+':'+[string]$hwnd.ToInt64());foreground=($foreground -eq $hwnd)}
  }catch{}
 })
 if($windows.Count -gt 32){throw 'Too many matching windows'}
 [pscustomobject]@{ok=$true;windows=@($windows)}|ConvertTo-Json -Depth 3 -Compress
}catch{[pscustomobject]@{ok=$false;windows=@()}|ConvertTo-Json -Compress}
