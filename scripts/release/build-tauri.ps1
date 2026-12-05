# Builds the signed Tauri installer and the release assets both updaters read (see tauri-release-assets.js).
# The password is read here, never stored; the key file stays outside the repository.
#   .\scripts\release\build-tauri.ps1 [-KeyPath <file>] [-Out <dir>]
param(
  [string]$KeyPath = (Join-Path $env:USERPROFILE '.tauri\rd-accounting.key'),
  [string]$Out = 'release-assets'
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $KeyPath -Raw
$secret = Read-Host 'Tauri signing key password' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $probe = New-TemporaryFile
  cargo tauri signer sign $probe.FullName *> $null
  $signed = $LASTEXITCODE -eq 0
  Remove-Item $probe.FullName, "$($probe.FullName).sig" -ErrorAction SilentlyContinue
  if (-not $signed) { throw 'Wrong password for the signing key; nothing was built. Turn off Vietnamese input (Unikey/EVKey) before typing it.' }
  cargo tauri build
  if ($LASTEXITCODE) { throw "cargo tauri build failed ($LASTEXITCODE)" }
  node scripts/release/tauri-release-assets.js --bundle-dir src-tauri/target/release/bundle/nsis --out $Out
  if ($LASTEXITCODE) { throw "tauri-release-assets failed ($LASTEXITCODE)" }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}
