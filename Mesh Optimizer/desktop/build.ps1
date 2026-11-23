# Builds a single-file Windows executable of the Mesh Optimizer web tool.
# Requires Node 20+ on PATH (uses Node's Single Executable Application support).
#   powershell -ExecutionPolicy Bypass -File build.ps1
param([string]$OutputName = 'Mesh Optimizer.exe')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host '1/3 Generating SEA blob…'
node --experimental-sea-config sea-config.json
if ($LASTEXITCODE -ne 0) { throw 'SEA blob generation failed.' }

Write-Host '2/3 Copying node.exe…'
$out = Join-Path $PSScriptRoot $OutputName
Copy-Item (Get-Command node).Source $out -Force

Write-Host '3/3 Injecting blob…'
npx -y postject $out NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if ($LASTEXITCODE -ne 0) { throw 'SEA injection failed.' }

Remove-Item sea-prep.blob
Write-Host "Done: $out ($([math]::Round((Get-Item $out).Length/1MB,1)) MB). Double-click to run."
