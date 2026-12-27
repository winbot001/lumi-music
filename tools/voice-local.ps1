param([Parameter(Mandatory=$true)][ValidateSet('probe','transcribe')][string]$Mode)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Reply($Ok,$Reason,$Text=''){
  [pscustomobject]@{ok=$Ok;reason=$Reason;text=$Text;culture='zh-CN'}|ConvertTo-Json -Compress
}
$engine=$null;$memory=$null
try{
  Add-Type -AssemblyName System.Speech
  $info=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object {$_.Culture.Name -eq 'zh-CN'}|Select-Object -First 1
  if(!$info){Reply $false 'local-recognizer-unavailable';exit}
  $engine=New-Object System.Speech.Recognition.SpeechRecognitionEngine($info.Id)
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  if($Mode -eq 'probe'){Reply $true 'local-recognizer-ready';exit}
  # Only a user-confirmed bounded PCM recording on stdin; never set microphone input.
  $inputStream=[Console]::OpenStandardInput();$memory=New-Object IO.MemoryStream;$buf=New-Object byte[] 8192
  while(($n=$inputStream.Read($buf,0,$buf.Length)) -gt 0){if($memory.Length+$n -gt 960044){Reply $false 'invalid-audio';exit};$memory.Write($buf,0,$n)}
  if($memory.Length -le 44){Reply $false 'invalid-audio';exit}
  $bytes=$memory.ToArray()
  if([Text.Encoding]::ASCII.GetString($bytes,0,4) -cne 'RIFF' -or [Text.Encoding]::ASCII.GetString($bytes,8,4) -cne 'WAVE' -or [Text.Encoding]::ASCII.GetString($bytes,12,4) -cne 'fmt ' -or [Text.Encoding]::ASCII.GetString($bytes,36,4) -cne 'data' -or [BitConverter]::ToUInt32($bytes,16) -ne 16 -or [BitConverter]::ToUInt16($bytes,20) -ne 1 -or [BitConverter]::ToUInt16($bytes,22) -ne 1 -or [BitConverter]::ToUInt32($bytes,24) -ne 16000 -or [BitConverter]::ToUInt32($bytes,28) -ne 32000 -or [BitConverter]::ToUInt16($bytes,32) -ne 2 -or [BitConverter]::ToUInt16($bytes,34) -ne 16 -or [BitConverter]::ToUInt32($bytes,40) -ne ($bytes.Length-44) -or [BitConverter]::ToUInt32($bytes,4) -ne ($bytes.Length-8) -or ($bytes.Length-44)%2 -ne 0){Reply $false 'invalid-audio';exit}
  $memory.Position=0;$engine.SetInputToWaveStream($memory)
  $parts=New-Object 'Collections.Generic.List[string]'
  for($i=0;$i -lt 8;$i++){$r=$engine.Recognize([TimeSpan]::FromSeconds(8));if($null -eq $r){break};if($r.Text){$parts.Add($r.Text)}}
  $text=($parts -join ' ').Trim()
  if(!$text){Reply $false 'empty-transcript';exit}
  Reply $true 'completed' $text.Substring(0,[Math]::Min(220,$text.Length))
}catch{Reply $false 'local-transcription-unavailable'}finally{if($engine){$engine.Dispose()};if($memory){$memory.Dispose()}}
# SIG # Begin signature block
# MIIHVAYJKoZIhvcNAQcCoIIHRTCCB0ECAQExDzANBglghkgBZQMEAgEFADB5Bgor
# BgEEAYI3AgEEoGswaTA0BgorBgEEAYI3AgEeMCYCAwEAAAQQH8w7YFlLCE63JNLG
# KX7zUQIBAAIBAAIBAAIBAAIBADAxMA0GCWCGSAFlAwQCAQUABCBc0oW8TGjYCkz7
# 6K/ogh0+xcct8o46hZBY6QUtdOC9OaCCBDQwggQwMIICmKADAgECAhAmZ8PDFDWV
# mENJ11du5e9mMA0GCSqGSIb3DQEBCwUAMDAxDTALBgNVBAoMBEx1bWkxHzAdBgNV
# BAMMFkx1bWkgTXVzaWMgU2VsZi1TaWduZWQwHhcNMjYxMjA1MDM0NDMxWhcNMjkx
# MjA1MDM1NDMxWjAwMQ0wCwYDVQQKDARMdW1pMR8wHQYDVQQDDBZMdW1pIE11c2lj
# IFNlbGYtU2lnbmVkMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA3A9m
# hRkYFmq3je0kPZE3hMJVixk4Ho2DXsoIKDWJPjbZrajLrnCftgDv/Ymovn0IyeUi
# lHOXbQBYtA709KvIRLICdEXumnekcZuuaAf+0IFTlN9EfxryghBZoA3YVCc/cHH5
# yKD/sFVgFIUuo97+eVr2fQvG7JRIMIOqqxDDsj/h83EHDkLO8fqaynvcrzmFI1qV
# XO7BLUq7FsMQ7Za4t8HNMO10T+WK+m6knmbVF7+ZEVXeQ4BtXbLYWIuh806B/YcL
# evYlxI6eM8hPu5TU/Nj5i39bCioJYPQ5Ll975U2WYS3aVz5xFcdi1xgXISfVBCAJ
# 5S5Vi15u2/WlgO345iwJ0ICZkD0+h1V04e/sGygORRfMDzeCKJ5q5ZuMJhpGqj6M
# Nsc3BNeaz5HNY3Hak/IuLgsHDndeWTqs40jH13lr0PCWUL7sKfiV6kygvuxmqEl5
# uNshtte1sHr7FZQYtxpzFeOmYFYmVTf5ZLJf5aNwrzqK1X56CwKicfM5HCdNAgMB
# AAGjRjBEMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDAzAdBgNV
# HQ4EFgQUqC4GptBfF114zxCui09+2oiExLAwDQYJKoZIhvcNAQELBQADggGBADM1
# b5F1NLSgQmn09SepwvY1pRtWLLTgiBgBoN6Hg6sRT/I4huplyjOrqu5i9LU4SPNX
# ojhMap8w59ODDZ2X0OCX5fVrr+tfehyysRVVXJjMuKeFI9jAeso9BeFyxmvv2V2e
# v/Hk79pVdGtCm/mgL87qgEHPLxguDzZ58l726sE8REEgldtOKm1camNyUT3Q5Vr5
# u5Hyvt17bBZQqtrNMmykVS9GMazX5jPLfHmrOAM7yqFdt6GRhyW7J7ro2wWobKfI
# O6HzpEaY/PkedYcFVRlT+RHxjYt5ak9LqQlh7FDsKw+IBgWij3WGVbz2SonSaoHA
# kdDkCw7AXurylzFaUoznQdSbNIiZPt5BCaMqBxDVe2cHUDb3jrC4Z3QTbtc2aRZz
# cMORCW86Dnz7wZPRD9oTrVLBR0Pl368y9CWo7496QBGXMMTWRrGXl3DiGnAFWeUL
# Yz9r2sKpfopA85HHoRkHqkUL0Bs6rpIcf68dRPvnVtW+Yeoza7iaD8MUykx0jDGC
# AnYwggJyAgEBMEQwMDENMAsGA1UECgwETHVtaTEfMB0GA1UEAwwWTHVtaSBNdXNp
# YyBTZWxmLVNpZ25lZAIQJmfDwxQ1lZhDSddXbuXvZjANBglghkgBZQMEAgEFAKCB
# hDAYBgorBgEEAYI3AgEMMQowCKACgAChAoAAMBkGCSqGSIb3DQEJAzEMBgorBgEE
# AYI3AgEEMBwGCisGAQQBgjcCAQsxDjAMBgorBgEEAYI3AgEVMC8GCSqGSIb3DQEJ
# BDEiBCBizTGdvSpZm7G00iNkyu6QxiNpAIlMGTsZ3AHbFeaPWDANBgkqhkiG9w0B
# AQEFAASCAYCYgUQNPHS3zv4AE+vrNniyIi0hlQOjV1gt9cBJ6mOmK+zEUR+Vpcv1
# 0M9MZsTm+8fJApWBrSt6b14mjTsIG1Whi4/Hob4fynaRxn20XX/+n3Fh6cexoAhV
# MBrp8oWCK9yP1CSr+uo3o8qucDfildBRtvYSYfpdho4eAESc+uIf4sXPWEecNOF0
# sNLYnPDqVmt8Rh41NxIPx0b5BTG1H+R2n19jVLBikohGusV+LwLJGmXzCADlsvzB
# KgyBZYUzoPhgWFtPD35ySTqtvM2hvO3tyoNfEVH2M2vLMWrQdEPypgoM9/T135d/
# DMZ4dhahmEnWVwVmj8fvgg9qGj8m6ytFG50LwM0PYD7naE1CWTsfLy1pyrA63FmF
# EYk2eKCs2pR4Q8mY10BoothzoG70BKqMYNsASO5uSL0SBoulHYAU1GdxPha3va7J
# mVXis+qaaK67NQxpcn+hmIo7lT4zv9ToupfzaSEmW9Vqs5JG5aNOUYj1qLsUj9X3
# VG/1faWFwZU=
# SIG # End signature block
