# PowerShell 7. Package build outputs and redistributable sources separately.
[CmdletBinding()]
param([switch]$SourceOnly,[switch]$BinaryOnly)
$ErrorActionPreference='Stop'
if ($SourceOnly -and $BinaryOnly) {throw 'Choose at most one archive mode'}
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $base=$pwd.Path
    $bin=Join-Path $base 'dist/Lumi Music 3.1'
    $dist=Join-Path $base 'dist'
    [void](New-Item -ItemType Directory -Path $dist -Force)
    $version=(Get-Content player/package.json -Raw|ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') {throw 'Invalid version'}
    $prefix="Lumi-Music-v$version"
    function Write-LumiZip([string]$name,[string]$folder,[string]$top,[string[]]$files) {
        $target=Join-Path $dist "$prefix-$name.zip"
        $tmp=Join-Path $dist ("archive-"+[guid]::NewGuid().ToString("N")+".tmp")
        $zip=[IO.Compression.ZipFile]::Open($tmp,'Create')
        try {
            foreach ($f in ($files|Sort-Object -Unique)) {
                $item=Get-Item -LiteralPath $f -Force
                if ($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw "Link $f"}
                $rel=[IO.Path]::GetRelativePath($folder,$item.FullName).Replace('\','/')
                $voice=($folder -eq $bin -and $rel.StartsWith('resources/voice/'))
                if ($rel -match '(^|/)(\.\.|\.agent-progress|\.env.*|\.git|target|node_modules|AppData|user-data|Cache|__pycache__)(/|$)|\.(log|key|pfx|p12|db|sqlite|lnk|pyc|wav)$') {throw "Unexpected path $rel"}
                if ($voice) {
                    # This subtree has a complete, pinned SHA-256 inventory checked before packaging.
                    if ($rel.EndsWith('.exe') -and $rel -notmatch '^resources/voice/(cosy-)?runtime/pythonw?\.exe$') {throw "Unexpected program $rel"}
                    if ($rel.EndsWith('.pem') -and $rel -ne 'resources/voice/cosy-runtime/Lib/site-packages/certifi/cacert.pem') {throw "Unexpected certificate $rel"}
                } else {
                    if ($rel -match '(^|/)data(/|$)|\.pem$') {throw "Unexpected local data $rel"}
                    if ($rel.EndsWith('.exe') -and $rel -notin 'Lumi Music.exe','lumi-island.exe') {throw "Unexpected executable $rel"}
                    if ($rel.EndsWith('.json') -and $rel -notin 'player/package.json','resources/app/package.json','vk_swiftshader_icd.json') {throw "Unexpected data $rel"}
                }
                $level=if($item.Length -gt 8000000){'Fastest'}else{'Optimal'}
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$item.FullName,"$top/$rel",$level)
            }
        } finally { $zip.Dispose() }
        $read=[IO.Compression.ZipFile]::OpenRead($tmp)
        try {
            if ($read.Entries.Count -ne ($files|Sort-Object -Unique).Count) {throw 'Count mismatch'}
            foreach ($entry in $read.Entries) {
                $stem=$entry.FullName.Substring($top.Length+1)
                $stream=$entry.Open()
                try { $hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)) }
                finally { $stream.Dispose() }
                $disk=[IO.File]::OpenRead([IO.Path]::Combine($folder,$stem))
                try { if($hash -ne [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($disk))){throw "Hash mismatch $stem"} }
                finally { $disk.Dispose() }
            }
            Write-Output "$name verified $($read.Entries.Count) files"
        } finally { $read.Dispose() }
        [IO.File]::Move($tmp,$target,$true)
    }
    if (!$SourceOnly) {
        foreach ($name in 'Lumi Music.exe','lumi-island.exe') {
            if ((Get-Item -LiteralPath (Join-Path $bin $name)).VersionInfo.ProductVersion -ne $version) {throw "Unexpected file version $name"}
        }
        if (Test-Path -LiteralPath (Join-Path $bin 'resources/app/motion-probe.cjs')) {throw 'Refusing QA build'}
        node tools/pack-voice.cjs --verify
        if ($LASTEXITCODE) {throw 'Voice manifest or engine validation failed'}
        $payload=(Get-ChildItem -LiteralPath $bin -File -Recurse).FullName
        Write-LumiZip 'win-x64' $bin 'Lumi Music 3.1' $payload
    }
    if (!$BinaryOnly) {
        $paths=@('Cargo.toml','Cargo.lock','LICENSE-MIT','LICENSE-APACHE','LICENSES.md','README.md','THIRD-PARTY-RUST.txt','.gitignore','.gitattributes',
            'player/README.md','player/LICENSE-MIT','player/package.json','player/main.js','player/preload.js','player/.gitignore',
            'player/docs/3.0-native-island.md','player/docs/2.1-motion.md','player/docs/motion-showcase.png','player/docs/motion-vinyl.png')
        foreach ($dir in 'crates','tools','docs','player/renderer','player/lib','player/assets','player/art','player/tests','player/preview','player/tools') {
            $paths += (Get-ChildItem -LiteralPath $dir -File -Recurse).FullName
        }
        $paths += (Get-ChildItem -LiteralPath engine -File -Filter '*.py').FullName
        Write-LumiZip 'source' $base 'LumiMusic-3.1' $paths
    }
    $sums=foreach ($zip in Get-ChildItem -LiteralPath $dist -Filter "$prefix-*.zip" -File | Sort-Object Name) {
        (Get-FileHash -LiteralPath $zip.FullName).Hash.ToLowerInvariant()+'  '+$zip.Name
    }
    $sums | Set-Content -Encoding ascii -LiteralPath (Join-Path $dist 'SHA256SUMS.txt')
    $sums
} finally { Pop-Location }
