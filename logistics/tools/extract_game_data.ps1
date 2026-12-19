# Pull the game's own definitions (assets.xml, templates.xml) out of your Anno 1800 install.
# PowerShell 5.1 or later, nothing to install. It only READS the game folder.
#
# Every game update adds a newer full copy of assets.xml in a later maindata\dataN.rda,
# so this reads only each archive's file list (seeks, a few MB), picks the copy in the
# highest-numbered archive and extracts it to Documents\Anno1800Logistics.
#
# Run:
#   powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Downloads\extract_game_data.ps1"
# Other install folder:
#   powershell -ExecutionPolicy Bypass -File ...\extract_game_data.ps1 -Game "D:\Games\Anno 1800"

param(
    [string]$Game = "C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 1800",
    [string]$Out  = (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Anno1800Logistics")
)
$ErrorActionPreference = "Stop"
$targets = @("data/config/export/main/asset/assets.xml", "data/config/export/main/asset/templates.xml")

function Expand-Zlib([byte[]]$data, [System.IO.Stream]$dest) {
    # zlib = 2-byte header + raw deflate (+ checksum, ignored)
    $ms = New-Object System.IO.MemoryStream($data, 2, $data.Length - 2)
    $ds = New-Object System.IO.Compression.DeflateStream($ms, [System.IO.Compression.CompressionMode]::Decompress)
    $ds.CopyTo($dest)
    $ds.Dispose(); $ms.Dispose()
}

function Get-RdaEntries([string]$path) {
    $entries = @()
    $fs = [System.IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
    try {
        $br = New-Object System.IO.BinaryReader($fs)
        $magic = [System.Text.Encoding]::ASCII.GetString($br.ReadBytes(18))
        if ($magic -ne "Resource File V2.2") { return $entries }
        $fs.Position = 784
        $off = [int64]$br.ReadUInt64()
        $size = $fs.Length
        while ($off -gt 0 -and $off -lt $size) {
            $fs.Position = $off
            $flags = $br.ReadUInt32(); $count = $br.ReadUInt32()
            $comp = [int64]$br.ReadUInt64(); $null = $br.ReadUInt64(); $next = [int64]$br.ReadUInt64()
            if ($count -gt 0 -and -not ($flags -band 4)) {
                $fs.Position = $off - $comp
                $hdr = $br.ReadBytes([int]$comp)
                if ($flags -band 1) {
                    $m = New-Object System.IO.MemoryStream
                    Expand-Zlib $hdr $m
                    $hdr = $m.ToArray(); $m.Dispose()
                }
                for ($i = 0; $i -lt $count; $i++) {
                    $b = $i * 560
                    $name = [System.Text.Encoding]::Unicode.GetString($hdr, $b, 520).Split([char]0)[0]
                    if ($targets -contains $name -and -not ($flags -band 8)) {
                        $entries += [pscustomobject]@{
                            Name = $name; Path = $path; Flags = $flags
                            Offset = [int64][BitConverter]::ToUInt64($hdr, $b + 520)
                            Comp   = [int64][BitConverter]::ToUInt64($hdr, $b + 528)
                            Size   = [int64][BitConverter]::ToUInt64($hdr, $b + 536)
                        }
                    }
                }
            }
            $off = $next
        }
    } finally { $fs.Dispose() }
    return $entries
}

$md = Join-Path $Game "maindata"
if (-not (Test-Path $md)) { Write-Host "Not found: $md  (use -Game to point at your Anno 1800 folder)"; exit 1 }
New-Item -ItemType Directory -Force -Path $Out | Out-Null

$archives = Get-ChildItem $md -Filter "data*.rda" | Where-Object { $_.Name -match '^data(\d+)\.rda$' } |
    Sort-Object { [int]($_.Name -replace '\D', '') }
$found = @{}
foreach ($a in $archives) {
    $n = [int]($a.Name -replace '\D', '')
    foreach ($e in (Get-RdaEntries $a.FullName)) {
        $e | Add-Member -NotePropertyName Archive -NotePropertyValue $n
        if (-not $found.ContainsKey($e.Name)) { $found[$e.Name] = @() }
        $found[$e.Name] += $e
    }
    Write-Host "scanned $($a.Name)"
}

foreach ($t in $targets) {
    if (-not $found.ContainsKey($t)) { Write-Host "NOT FOUND: $t"; continue }
    $hits = @($found[$t] | Sort-Object Archive)
    $use = $hits[-1]
    Write-Host ("{0}: in {1} -> using data{2}" -f $t, (($hits | ForEach-Object { "data$($_.Archive)" }) -join ", "), $use.Archive)
    $fs = [System.IO.File]::Open($use.Path, 'Open', 'Read', 'ReadWrite')
    $br = New-Object System.IO.BinaryReader($fs)
    $fs.Position = $use.Offset
    $raw = $br.ReadBytes([int]$use.Comp)
    $fs.Dispose()
    $dst = Join-Path $Out ([System.IO.Path]::GetFileName($t))
    $os = [System.IO.File]::Create($dst)
    if ($use.Flags -band 1) { Expand-Zlib $raw $os } else { $os.Write($raw, 0, $raw.Length) }
    $os.Dispose()
    Write-Host ("  wrote {0} ({1:N0} MB)" -f $dst, ((Get-Item $dst).Length / 1MB))
}
Write-Host "Done. Nothing in the game folder was changed. Output: $Out"
