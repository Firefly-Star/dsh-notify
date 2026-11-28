# Human visual check for dsh-notify.
#
# Compiles helper/Program.cs into the same per-user cache the host uses, then
# runs the helper's --demo mode: four rows arrive over a few seconds (question,
# agent notification, another session, another question), then the helper
# exits on its own after about 19 seconds.
#
# Run:
#   powershell -NoProfile -ExecutionPolicy Bypass -File test\run-demo.ps1
#
# ASCII-only: Windows PowerShell 5.1 reads a BOM-less .ps1 as ANSI.

[CmdletBinding()]
param(
    [string]$PluginDir = '',
    [switch]$NoCompile
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($PluginDir)) {
    $PluginDir = Split-Path -Parent $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($PluginDir)) {
        $PluginDir = (Get-Location).Path
    }
}

$source = Join-Path $PluginDir 'helper\Program.cs'
if (-not (Test-Path -LiteralPath $source)) { throw "helper source not found: $source" }

$cacheDir = Join-Path $env:LOCALAPPDATA 'dsh-notify\bin'
$exe = Join-Path $cacheDir 'dsh-notify-helper.exe'
$runExe = $exe

if (-not $NoCompile) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    }
    if (-not (Test-Path -LiteralPath $csc)) { throw 'csc.exe not found' }

    $stale = $true
    if (Test-Path -LiteralPath $exe) {
        $stale = (Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $exe).LastWriteTimeUtc
    }
    if ($stale) {
        New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
        $runExe = "$exe.new"
        Remove-Item -LiteralPath $runExe -Force -ErrorAction SilentlyContinue
        Write-Host "compiling $source ..."
        & $csc /nologo /target:winexe /optimize+ "/out:$runExe" /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll "$source"
        if ($LASTEXITCODE -ne 0) { throw 'helper compilation failed' }
    }
}

if (-not (Test-Path -LiteralPath $runExe)) { throw "helper not found: $runExe" }

Write-Host ''
Write-Host 'Look at the bottom-left of the primary screen.' -ForegroundColor Cyan
Write-Host 'Rows: dsh-plugins question / dsh-plugins notification / edge-cdp notification / LearnCANN question.'
Write-Host 'The read button removes a row; drag the header to move the list; the dash collapses to the tray.'
Write-Host 'The demo closes itself in about 19 seconds.'
Write-Host ''

& $runExe --demo
