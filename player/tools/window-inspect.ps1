param(
  [Parameter(Mandatory=$true)][ValidateSet('focus','inspect','select-tab','set-checkbox')][string]$Mode,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9]{1,16}$')][string]$WindowHandle,
  [Parameter(Mandatory=$true)][ValidateLength(1,4096)][string]$ExpectedTitleB64,
  [string]$ControlId,
  [string]$ExpectedControlNameB64,
  [string]$ExpectedPid,
  [string]$ExpectedProcessStamp,
  [string]$ExpectedChecked,
  [string]$DesiredChecked
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
function Reply($Ok,$Reason,$Controls=@(),$Diagnostics=$null,$Identity=$null,$Checked=$null){$result=[ordered]@{ok=$Ok;reason=$Reason;controls=@($Controls);diagnostics=$Diagnostics};if($Identity){$result.windowPid=$Identity.windowPid;$result.processStamp=$Identity.processStamp};if($null -ne $Checked){$result.checked=[bool]$Checked};[pscustomobject]$result|ConvertTo-Json -Depth 5 -Compress}
$SafeCheckboxNames=@('word wrap','auto wrap','show line numbers','show whitespace','show status bar','show gridlines',(-join @([char]33258,[char]21160,[char]25442,[char]34892)),(-join @([char]26174,[char]31034,[char]34892,[char]21495)),(-join @([char]26174,[char]31034,[char]31354,[char]30333,[char]23383,[char]31526)),(-join @([char]26174,[char]31034,[char]29366,[char]24577,[char]26639)),(-join @([char]26174,[char]31034,[char]32593,[char]26684,[char]32447)))
function ProcessStamp([uint32]$Id){try{return [string](Get-Process -Id $Id -ErrorAction Stop).StartTime.ToUniversalTime().Ticks}catch{return ''}}
try {
  $id=[Int64]::Parse($WindowHandle,[Globalization.CultureInfo]::InvariantCulture)
  if($id -le 0 -or $id -gt 9007199254740991){Reply $false 'invalid-handle';exit}
  $expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedTitleB64))
  if([string]::IsNullOrWhiteSpace($expected) -or $expected.Length -gt 1000){Reply $false 'invalid-title';exit}
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class LumiTargetWindow {
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd,StringBuilder text,int count);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd,int cmd);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
  $hwnd=[IntPtr]::new($id)
  if(![LumiTargetWindow]::IsWindow($hwnd)){Reply $false 'window-gone';exit}
  $title=[Text.StringBuilder]::new(1001);[void][LumiTargetWindow]::GetWindowText($hwnd,$title,$title.Capacity)
  if($title.ToString() -cne $expected){Reply $false 'window-changed';exit}
  [uint32]$pidOfWindow=0;[void][LumiTargetWindow]::GetWindowThreadProcessId($hwnd,[ref]$pidOfWindow)
  if(!$pidOfWindow){Reply $false 'window-gone';exit}
  if($Mode -eq 'focus'){
    if([LumiTargetWindow]::IsIconic($hwnd)){[void][LumiTargetWindow]::ShowWindowAsync($hwnd,9)}
    [void][LumiTargetWindow]::SetForegroundWindow($hwnd)
    Start-Sleep -Milliseconds 200
        $checkTitle=[Text.StringBuilder]::new(1001);[void][LumiTargetWindow]::GetWindowText($hwnd,$checkTitle,$checkTitle.Capacity)
    [uint32]$checkPid=0;[void][LumiTargetWindow]::GetWindowThreadProcessId($hwnd,[ref]$checkPid)
    if([LumiTargetWindow]::GetForegroundWindow() -eq $hwnd -and $checkPid -eq $pidOfWindow -and $checkTitle.ToString() -ceq $expected){Reply $true 'foreground-confirmed'}else{Reply $false 'foreground-not-confirmed'}
    exit
  }
  $identity=$null;$stamp=ProcessStamp $pidOfWindow;if($stamp -match '^\d{15,20}$'){$identity=@{windowPid=[int64]$pidOfWindow;processStamp=$stamp}}
  $expectedControl=''
  if($Mode -in @('select-tab','set-checkbox')){
    if($ControlId -notmatch '^-?\d+(,-?\d+){0,20}$' -or $ControlId.Length -gt 200 -or [string]::IsNullOrWhiteSpace($ExpectedControlNameB64) -or $ExpectedControlNameB64.Length -gt 1024){Reply $false 'invalid-tab';exit}
    $expectedControl=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ExpectedControlNameB64))
    if(!$expectedControl.Trim() -or $expectedControl.Length -gt 120){Reply $false 'invalid-tab';exit}
  }
  if($Mode -eq 'set-checkbox' -and (!$identity -or $ExpectedPid -notmatch '^\d{1,10}$' -or [uint64]$ExpectedPid -ne $pidOfWindow -or $ExpectedProcessStamp -cne $stamp -or $ExpectedChecked -cnotin @('on','off') -or $DesiredChecked -cnotin @('on','off') -or $SafeCheckboxNames -notcontains $expectedControl)){Reply $false 'checkbox-invalid-or-window-changed';exit}
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if(!$root -or $root.Current.ProcessId -ne $pidOfWindow){Reply $false 'accessibility-unavailable';exit}
  $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
  $queue=[Collections.Generic.Queue[object]]::new();$queue.Enqueue(@{element=$root;depth=0})
  $allowed=@('ControlType.Button','ControlType.MenuItem','ControlType.TabItem','ControlType.CheckBox','ControlType.RadioButton','ControlType.ComboBox','ControlType.ToolBar')
  $items=[Collections.Generic.List[object]]::new();$visited=0;$readErrors=0;$walkErrors=0;$candidate=$null;$checkboxCandidate=$null;$checkboxNameCount=0
  while($queue.Count -gt 0 -and $visited -lt 160 -and $items.Count -lt 40){
    $entry=$queue.Dequeue();$el=$entry.element;$depth=$entry.depth;$visited++
    try {
      $c=$el.Current
      if($c.ProcessId -ne $pidOfWindow -or $c.IsPassword){continue}
      $type=$c.ControlType.ProgrammaticName
      if($allowed -contains $type -and ![string]::IsNullOrWhiteSpace($c.Name)){
        $name=($c.Name -replace '[\x00-\x1f\x7f]',' ').Trim()
        $entry=[ordered]@{kind=$type.Replace('ControlType.','');name=$name.Substring(0,[Math]::Min(120,$name.Length));enabled=[bool]$c.IsEnabled}
        if($type -eq 'ControlType.TabItem' -and $c.IsEnabled -and $name.Length -le 120){
          $pattern=$null
          if($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)){
            $controlKey=($el.GetRuntimeId() -join ',')
            if($controlKey -match '^-?\d+(,-?\d+){0,20}$' -and $controlKey.Length -le 200){
              $entry.controlId=$controlKey;$entry.selectable=$true;$entry.selected=[bool]$pattern.Current.IsSelected
              if($Mode -eq 'select-tab' -and $controlKey -ceq $ControlId -and $c.Name -ceq $expectedControl){
                if($candidate){Reply $false 'ambiguous-tab';exit}
                $candidate=$pattern
              }
            }
          }
        }
        if($type -eq 'ControlType.CheckBox'){
          if($Mode -eq 'set-checkbox' -and $c.Name -ieq $expectedControl){$checkboxNameCount++}
          if($identity -and $c.IsEnabled -and !$c.IsOffscreen -and $c.Name -ceq $name -and $SafeCheckboxNames -contains $c.Name){
            $toggle=$null
            if($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$toggle)){
              $key=($el.GetRuntimeId() -join ',');$state=$toggle.Current.ToggleState.ToString()
              if($key -match '^-?\d+(,-?\d+){0,20}$' -and $key.Length -le 200 -and $state -in @('On','Off')){
                $entry.controlId=$key;$entry.toggleable=$true;$entry.checked=($state -eq 'On');
                if($Mode -eq 'set-checkbox' -and $key -ceq $ControlId -and $c.Name -ceq $expectedControl){if($checkboxCandidate){Reply $false 'checkbox-ambiguous';exit};$checkboxCandidate=@{element=$el;pattern=$toggle}}
              }
            }
          }
        }
        $items.Add([pscustomobject]$entry)
      }
    }catch{$readErrors++;continue}
    if($depth -lt 8){
      try {
        $child=$walker.GetFirstChild($el);$siblings=0
        while($child -and $siblings -lt 60 -and $queue.Count -lt 160){
          $queue.Enqueue(@{element=$child;depth=$depth+1});$child=$walker.GetNextSibling($child);$siblings++
        }
      }catch{$walkErrors++}
    }
  }
  # Verify identity again before returning the limited local observation.
  $after=[Text.StringBuilder]::new(1001);[void][LumiTargetWindow]::GetWindowText($hwnd,$after,$after.Capacity)
  [uint32]$afterPid=0;[void][LumiTargetWindow]::GetWindowThreadProcessId($hwnd,[ref]$afterPid)
  if($after.ToString() -cne $expected -or $afterPid -ne $pidOfWindow){Reply $false 'window-changed';exit}
  if($Mode -eq 'select-tab'){
    if(!$candidate){Reply $false 'tab-not-found-or-unavailable';exit}
    # This is selection of one verified TabItem only. Never Invoke arbitrary controls.
    try{
      if(!$candidate.Current.IsSelected){$candidate.Select()}
      Start-Sleep -Milliseconds 180
      $afterTitle=[Text.StringBuilder]::new(1001);[void][LumiTargetWindow]::GetWindowText($hwnd,$afterTitle,$afterTitle.Capacity)
      [uint32]$finalPid=0;[void][LumiTargetWindow]::GetWindowThreadProcessId($hwnd,[ref]$finalPid)
      if($candidate.Current.IsSelected -and $finalPid -eq $pidOfWindow -and [LumiTargetWindow]::IsWindow($hwnd)){Reply $true 'tab-selected-confirmed';exit}
      Reply $false 'tab-selection-unconfirmed';exit
    }catch{Reply $false 'tab-selection-unconfirmed';exit}
  }

  $diag=@{visited=$visited;readErrors=$readErrors;walkErrors=$walkErrors;truncated=($queue.Count -gt 0)}
  if($Mode -eq 'set-checkbox'){
    if(!$checkboxCandidate -or $checkboxNameCount -ne 1 -or $diag.truncated -or $readErrors -or $walkErrors){Reply $false 'checkbox-ambiguous-or-incomplete';exit}
    try{
      $target=$checkboxCandidate.element;$pattern=$checkboxCandidate.pattern
      $c=$target.Current;$state=$pattern.Current.ToggleState.ToString()
      if($c.ProcessId -ne $pidOfWindow -or $c.Name -cne $expectedControl -or $c.IsPassword -or !$c.IsEnabled -or $c.IsOffscreen -or $c.ControlType.ProgrammaticName -ne 'ControlType.CheckBox' -or ($target.GetRuntimeId() -join ',') -cne $ControlId -or $state.ToLowerInvariant() -cne $ExpectedChecked -or (ProcessStamp $pidOfWindow) -cne $stamp){Reply $false 'checkbox-state-changed';exit}
      if($state.ToLowerInvariant() -cne $DesiredChecked){$pattern.Toggle()}
      Start-Sleep -Milliseconds 180
      $c=$target.Current;$final=$pattern.Current.ToggleState.ToString()
      $finalTitle=[Text.StringBuilder]::new(1001);[void][LumiTargetWindow]::GetWindowText($hwnd,$finalTitle,$finalTitle.Capacity)
      [uint32]$finalPid=0;[void][LumiTargetWindow]::GetWindowThreadProcessId($hwnd,[ref]$finalPid)
      if($final -in @('On','Off') -and $final.ToLowerInvariant() -ceq $DesiredChecked -and $finalTitle.ToString() -ceq $expected -and $finalPid -eq $pidOfWindow -and (ProcessStamp $pidOfWindow) -ceq $stamp -and $c.ProcessId -eq $pidOfWindow -and $c.Name -ceq $expectedControl -and $c.ControlType.ProgrammaticName -eq 'ControlType.CheckBox' -and ($target.GetRuntimeId() -join ',') -ceq $ControlId){Reply $true 'checkbox-state-confirmed' @() $null $identity ($final -eq 'On');exit}
      Reply $false 'checkbox-state-unconfirmed';exit
    }catch{Reply $false 'checkbox-state-unconfirmed';exit}
  }
  # Incomplete inspection results are not actionable checkboxes.
  if($diag.truncated -or $readErrors -or $walkErrors){foreach($item in $items){if($item.kind -eq 'CheckBox'){$item.PSObject.Properties.Remove('toggleable');$item.PSObject.Properties.Remove('controlId');$item.PSObject.Properties.Remove('checked')}}}
  if($items.Count -gt 0){Reply $true 'controls-read' ($items.ToArray()) $diag $identity}
  elseif($readErrors -gt 0 -or $walkErrors -gt 0){Reply $false 'accessibility-query-incomplete' @() $diag}
  else{Reply $true 'no-supported-controls' @() $diag}
}catch{Reply $false 'window-operation-unavailable'}
