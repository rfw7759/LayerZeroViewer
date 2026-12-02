# Builds a single-file Windows executable of the Mesh Optimizer web tool.
# Requires Node 20+ on PATH (uses Node's Single Executable Application support).
#   powershell -ExecutionPolicy Bypass -File build.ps1
param()
$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'Mesh Optimizer.exe'
$staged = Join-Path $PSScriptRoot 'Mesh Optimizer.build'
$blob = Join-Path $PSScriptRoot 'sea-prep.blob'
$running = Get-CimInstance Win32_Process -Filter "Name = 'Mesh Optimizer.exe'" |
  Where-Object { $_.ExecutablePath -eq $out }
if ($running) { throw 'Close Mesh Optimizer before rebuilding. The existing executable has not been changed.' }

Set-Location $PSScriptRoot
try {
  node '..\..\Home Page Demo\viewer\sync-runtime.cjs'
  if ($LASTEXITCODE -ne 0) { throw 'Home Page runtime synchronization failed.' }

  Write-Host '1/3 Generating SEA blob…'
  node --experimental-sea-config sea-config.json
  if ($LASTEXITCODE -ne 0) { throw 'SEA blob generation failed.' }

  Write-Host '2/3 Copying node.exe…'
  Copy-Item (Get-Command node).Source $staged -Force

  Write-Host '3/3 Injecting blob…'
  npx -y postject $staged NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
  if ($LASTEXITCODE -ne 0) { throw 'SEA injection failed.' }

  Move-Item -LiteralPath $staged -Destination $out -Force
  Write-Host "Done: $out ($([math]::Round((Get-Item $out).Length/1MB,1)) MB). Double-click to run."
} finally {
  if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged }
  if (Test-Path -LiteralPath $blob) { Remove-Item -LiteralPath $blob }
}
