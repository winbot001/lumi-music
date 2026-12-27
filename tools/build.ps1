# PowerShell 7, Windows x64. Caller sets LUMI_MOTION_RUNTIME to the verified 2.1 folder.
[CmdletBinding()]
param([switch]$Sign, [switch]$Offline, [string]$RcEdit)
$ErrorActionPreference='Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    if (!$env:LUMI_MOTION_RUNTIME) { throw 'Set LUMI_MOTION_RUNTIME to the extracted 2.1 Motion runtime.' }
    if (!$RcEdit) {
        $RcEdit=Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe'
    }
    if ((Get-FileHash -LiteralPath $RcEdit).Hash -ne 'AB53500D556FD824636621BCA7DBECD8583BA181891C3E9EFDCF16B72A28B0CD') {throw 'Expected rcedit-x64 from winCodeSign 2.6.0'}
    if ($Sign) {
        . ./player/tools/portable.ps1
        $cert=Get-LumiSigner
    }
    $argsList=@('build','--release','--locked')
    if ($Offline) { $argsList+='--offline' }
    # Do not ship the build account or workspace path in Rust panic locations.
    $previousFlags=$env:CARGO_ENCODED_RUSTFLAGS
    try {
        $flags=@()
        if ($previousFlags) { $flags+=$previousFlags.Split([char]31) }
        elseif ($env:RUSTFLAGS) { $flags+=$env:RUSTFLAGS.Trim() -split '\s+' }
        $flags+="--remap-path-prefix=$HOME=build-user"
        $flags+="--remap-path-prefix=$($pwd.Path)=lumi"
        $env:CARGO_ENCODED_RUSTFLAGS=$flags -join [char]31
        & cargo @argsList
        if ($LASTEXITCODE) {throw 'Native build failed'}
    } finally { $env:CARGO_ENCODED_RUSTFLAGS=$previousFlags }
    & ./tools/licenses.ps1
    node player/tools/build-motion.cjs
    if ($LASTEXITCODE) {throw 'Runtime verification or packaging failed'}
    node tools/pack-voice.cjs
    if ($LASTEXITCODE) {throw 'Failed to stage voice package'}
    $out=(Resolve-Path 'dist/Lumi Music 3.1').Path
    $version=(Get-Content player/package.json -Raw|ConvertFrom-Json).version
    $icon=Join-Path $out 'resources/app/assets/icon.ico'
    # Resource updates must start from the unsigned Lumi template. Only the
    # verified copy in our new output directory is ever modified.
    $template=Join-Path $out 'Lumi Music.exe'
    if ((Get-FileHash -LiteralPath $template).Hash -ne '4A011C68AE2FE2BF8972B14F30A60079D0FF52BF6BF016FF11F032BAE8E2C916') {throw 'Unexpected template'}
    $sdk=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
    $signTool=Get-ChildItem -Path "$sdk/10.*/x64/signtool.exe" | Sort-Object FullName -Descending | Select-Object -First 1
    if (!$signTool) {throw 'Install Windows SDK signing tools'}
    & $signTool.FullName remove /s $template
    if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $template).Hash -ne '54E957FD6E590F1E86F3B9D5DCE55609A5755529686BE8070C1AE7011C9561E9') {throw 'Unexpected unsigned template'}
    foreach ($name in 'Lumi Music.exe','lumi-island.exe') {
        $exe=Join-Path $out $name
        $title=if ($name -eq 'Lumi Music.exe') {'Lumi Music 3.1'} else {'Lumi Music 3.1 Island'}
        & $RcEdit $exe --set-icon $icon --set-version-string ProductName 'Lumi Music' --set-version-string FileDescription $title --set-version-string OriginalFilename $name --set-file-version $version --set-product-version $version
        if ($LASTEXITCODE) {throw "Exe metadata update failed for $name"}
        if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ne $version) {throw "Wrong version on $name"}
        if ($Sign) {
            $signature=Set-AuthenticodeSignature -LiteralPath $exe -Certificate $cert -HashAlgorithm SHA256
            if (!$signature.SignerCertificate -or $signature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) {throw "Could not sign $name ($($signature.StatusMessage))"}
            $check=Get-AuthenticodeSignature -LiteralPath $exe
            if ($check.Status -ne 'Valid' -or $check.SignerCertificate.Thumbprint -ne $cert.Thumbprint) {throw "Signature did not validate on $name ($($check.Status))"}
            Write-Output "Signed $name $version $($check.Status)"
        }
    }
    Copy-Item -LiteralPath 'docs/使用说明.txt' -Destination $out -Force
    $notes=Join-Path $out 'docs'
    [void](New-Item -ItemType Directory -Force -Path $notes)
    Copy-Item -LiteralPath 'docs/preview' -Destination $notes -Recurse -Force
    foreach($doc in 'voice','island-voice','recognition','cosyvoice','development'){
        Copy-Item -LiteralPath "docs/$doc.md" -Destination $notes -Force
    }
    if ((Get-FileHash -LiteralPath (Join-Path $out 'resources/app/tools/voice-local.ps1')).Hash -ne (Get-FileHash -LiteralPath 'tools/voice-local.ps1').Hash) {throw 'Changed voice helper'}
    Write-Output "Built $out"
} finally { Pop-Location }
