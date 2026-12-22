$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 is required.' }
$project = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $project '.private\approval-toast'
$module = Join-Path $cache 'BurntToast-1.1.0'
$manifest = Join-Path $module 'BurntToast.psd1'
$archive = Join-Path $cache 'BurntToast.1.1.0.nupkg'
$expectedHash = '2D29036FD1E1879E6641F8C14275F5DDC296E77595AF3C1833310E803A0344DF'
if (Test-Path -LiteralPath $manifest -PathType Leaf) { Write-Output 'Shared Terminal toast dependency is already present.'; return }
if (Test-Path -LiteralPath $module) { throw 'Incomplete module directory exists; inspect it before retrying.' }
[void][IO.Directory]::CreateDirectory($cache)
if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    Invoke-WebRequest -Uri 'https://www.powershellgallery.com/api/v2/package/BurntToast/1.1.0' -OutFile $archive -TimeoutSec 60
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne $expectedHash) { throw 'Dependency checksum mismatch; no code loaded.' }
[IO.Compression.ZipFile]::ExtractToDirectory($archive, $module)
if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw 'Dependency manifest is missing.' }
Write-Output 'Installed the project-local Windows notification dependency.'
