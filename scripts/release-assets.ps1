[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+(?:-preview\.[0-9]+)?$')][string]$Version,
    [string]$Dist = 'dist',
    [switch]$WriteChecksums
)

$ErrorActionPreference = 'Stop'
$directory = (Get-Item -LiteralPath $Dist).FullName
$setup = "Jiajian-Setup-$Version-x64.exe"
$channel = if ($Version.Contains('-preview.')) { 'preview.yml' } else { 'latest.yml' }
$payloads = @($setup, "$setup.blockmap", $channel)
$lines = foreach ($name in $payloads) {
    $digest = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $directory $name)
    $digest.Hash.ToLowerInvariant() + '  ' + $name
}
$contents = ($lines -join "`n") + "`n"
$checksumName = 'SHA256SUMS.txt'
$checksumPath = Join-Path $directory $checksumName
if ($WriteChecksums) {
    [IO.File]::WriteAllText($checksumPath, $contents, [Text.UTF8Encoding]::new($false))
} elseif ([IO.File]::ReadAllText($checksumPath) -cne $contents) {
    throw 'SHA256SUMS.txt 与待发布文件不符。'
}
$payloads + $checksumName
