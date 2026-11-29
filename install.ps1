# dsh-notify: wire the plugin into a DSH profile and precompile its helper.
#
# Steps, each checking before it acts and stopping on failure:
#   1. Wire dependencies + dsh.profile.bundles into the profile manifest.
#   2. Link this directory into the profile's node_modules as a junction.
#   3. Precompile helper/Program.cs into %LOCALAPPDATA%\dsh-notify\bin
#      (the host would also compile it lazily on first use).
#   4. Print what to do next.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DryRun
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -NoCompile
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Uninstall
#
# ASCII-only on purpose: Windows PowerShell 5.1 reads a BOM-less file as ANSI,
# so a CJK literal in a .ps1 breaks the parse. Docs stay Chinese, code stays
# ASCII. Keep it that way.

[CmdletBinding()]
param(
    [string]$ProfileDir = (Join-Path $env:USERPROFILE '.dsh\profiles\web'),
    [string]$PluginDir = '',
    [switch]$DryRun,
    [switch]$NoCompile,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$PluginName = 'dsh-notify'

if ([string]::IsNullOrWhiteSpace($PluginDir)) {
    $PluginDir = $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($PluginDir)) {
        $PluginDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
    }
}

function Say  { param([string]$Text) Write-Host $Text }
function Ok   { param([string]$Text) Write-Host "[ OK ] $Text" -ForegroundColor Green }
function Warn { param([string]$Text) Write-Host "[WARN] $Text" -ForegroundColor Yellow }
function Fail { param([string]$Text) Write-Host "[FAIL] $Text" -ForegroundColor Red; exit 1 }
function Step { param([string]$Text) Write-Host "`n--- $Text ---" -ForegroundColor Cyan }

# --- 0. preflight -----------------------------------------------------------
Step 'preflight'

if (-not (Test-Path -LiteralPath $PluginDir)) { Fail "plugin directory not found: $PluginDir" }
$PluginDir = (Resolve-Path -LiteralPath $PluginDir).Path
$manifestPath = Join-Path $PluginDir 'package.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { Fail "plugin manifest not found: $manifestPath" }
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.name -ne $PluginName) { Fail "unexpected plugin name: $($manifest.name)" }
Ok "plugin $($manifest.name)@$($manifest.version) at $PluginDir"

foreach ($entry in @('index.js', 'client.js', 'cordis.patch.yml', 'helper\Program.cs')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PluginDir $entry))) { Fail "missing entry file: $entry" }
}
Ok 'entry files present'

if (-not (Test-Path -LiteralPath $ProfileDir)) { Fail "profile directory not found: $ProfileDir" }
$profileManifestPath = Join-Path $ProfileDir 'package.json'
if (-not (Test-Path -LiteralPath $profileManifestPath)) { Fail "profile manifest not found: $profileManifestPath" }
Ok "profile at $ProfileDir"

$linkPath = Join-Path $ProfileDir "node_modules\$PluginName"

# --- 1. uninstall -----------------------------------------------------------
if ($Uninstall) {
    Step 'uninstall'
    if ($DryRun) {
        Say "would remove dependency + bundle row for $PluginName"
        Say "would remove $linkPath"
        Say 'done (dry run)'
        exit 0
    }

    $original = Get-Content -LiteralPath $profileManifestPath -Raw -Encoding UTF8
    $backup = "$profileManifestPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item -LiteralPath $profileManifestPath -Destination $backup
    Ok "backup: $backup"

    $parsed = $original | ConvertFrom-Json
    $deps = [ordered]@{}
    foreach ($property in $parsed.dependencies.PSObject.Properties) {
        if ($property.Name -ne $PluginName) { $deps[$property.Name] = $property.Value }
    }
    $bundles = @($parsed.dsh.profile.bundles | Where-Object { $_ -ne $PluginName })
    $parsed.dependencies = [pscustomobject]$deps
    $parsed.dsh.profile.bundles = $bundles
    $json = $parsed | ConvertTo-Json -Depth 20
    [System.IO.File]::WriteAllText($profileManifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    Ok 'profile manifest updated'

    if (Test-Path -LiteralPath $linkPath) {
        $item = Get-Item -LiteralPath $linkPath -Force
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            Remove-Item -LiteralPath $linkPath -Force
        } else {
            Remove-Item -LiteralPath $linkPath -Recurse -Force
        }
        Ok "removed $linkPath"
    }
    Say ''
    Ok 'uninstalled (compiled helper cache was left in %LOCALAPPDATA%\dsh-notify)'
    exit 0
}

# --- 2. wire the profile manifest ------------------------------------------
Step 'wire plugin into profile'

$original = Get-Content -LiteralPath $profileManifestPath -Raw -Encoding UTF8
$parsed = $original | ConvertFrom-Json
$alreadyDependency = $parsed.dependencies.PSObject.Properties.Name -contains $PluginName
$alreadyBundle = @($parsed.dsh.profile.bundles) -contains $PluginName

if ($alreadyDependency -and $alreadyBundle) {
    Ok 'already wired (dependencies + bundles)'
} elseif ($DryRun) {
    Say "would add dependency $PluginName -> $PluginDir"
    Say "would append $PluginName to dsh.profile.bundles"
} else {
    $backup = "$profileManifestPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item -LiteralPath $profileManifestPath -Destination $backup
    Ok "backup: $backup"

    $text = $original
    if (-not $alreadyDependency) {
        $urlPath = ($PluginDir -replace '\\', '/')
        $text = $text -replace '("dependencies"\s*:\s*\{)', "`$1`n    `"$PluginName`": `"file:///$urlPath`","
    }
    if (-not $alreadyBundle) {
        $text = $text -replace '("bundles"\s*:\s*\[)([^\]]*?)(\s*\])', "`$1`$2,`n        `"$PluginName`"`$3"
    }
    $check = $text | ConvertFrom-Json
    if (-not $check.dependencies.PSObject.Properties.Name.Contains($PluginName)) { Fail 'dependency edit did not apply' }
    if (-not (@($check.dsh.profile.bundles) -contains $PluginName)) { Fail 'bundle edit did not apply' }
    [System.IO.File]::WriteAllText($profileManifestPath, $text, (New-Object System.Text.UTF8Encoding($false)))
    Ok 'profile manifest updated'
}

# --- 3. node_modules junction ----------------------------------------------
Step 'link the package into node_modules'

$linkIsReal = $false
if (Test-Path -LiteralPath $linkPath) {
    $item = Get-Item -LiteralPath $linkPath -Force
    $linkIsReal = ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
}

if ($linkIsReal) {
    Ok "link exists: $linkPath"
} elseif ($DryRun) {
    Say "would create junction $linkPath -> $PluginDir"
} else {
    if (Test-Path -LiteralPath $linkPath) {
        Warn 'existing entry is a plain directory, replacing it with a junction'
        Remove-Item -LiteralPath $linkPath -Recurse -Force
    }
    $modulesDir = Join-Path $ProfileDir 'node_modules'
    New-Item -ItemType Directory -Path $modulesDir -Force | Out-Null
    & cmd /c "mklink /J `"$linkPath`" `"$PluginDir`"" | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "mklink failed for $linkPath" }

    $item = Get-Item -LiteralPath $linkPath -Force
    if ((($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {
        Fail "link was not created as a reparse point: $linkPath"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $linkPath 'index.js'))) {
        Fail "link does not reach the plugin entry: $linkPath"
    }
    Ok "linked $linkPath -> $PluginDir"
}

# --- 4. precompile the helper ----------------------------------------------
Step 'precompile desktop helper'

if ($NoCompile) {
    Warn 'skipped (-NoCompile); the host will compile it on first notification'
} elseif ($env:OS -ne 'Windows_NT') {
    Warn 'not Windows; the desktop helper is Windows-only'
} else {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    }
    if (-not (Test-Path -LiteralPath $csc)) {
        Warn 'csc.exe not found; the host will fail to compile the helper'
    } else {
        $cacheDir = Join-Path $env:LOCALAPPDATA 'dsh-notify\bin'
        $exe = Join-Path $cacheDir 'dsh-notify-helper.exe'
        $source = Join-Path $PluginDir 'helper\Program.cs'
        $stale = $true
        if (Test-Path -LiteralPath $exe) {
            $stale = (Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $exe).LastWriteTimeUtc
        }
        if (-not $stale) {
            Ok "helper is up to date: $exe"
        } elseif ($DryRun) {
            Say "would compile $source -> $exe"
        } else {
            New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
            $staged = "$exe.new"
            Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
            & $csc /nologo /target:winexe /optimize+ "/out:$staged" /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll "$source"
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $staged)) { Fail 'helper compilation failed' }
            # A running helper locks its exe; renaming the running image is
            # allowed, so the old process keeps working while the next spawn
            # uses the new build.
            $old = "$exe.old"
            Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $exe) {
                Move-Item -LiteralPath $exe -Destination $old -Force
            }
            Move-Item -LiteralPath $staged -Destination $exe -Force
            Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
            Ok "compiled $exe"
        }
    }
}

# --- 5. next step -----------------------------------------------------------
Step 'done'
Say ''
if ($DryRun) {
    Say "  $PluginName would be wired into $ProfileDir (dry run: nothing changed)"
} else {
    Say "  $PluginName is wired into $ProfileDir"
}
Say ''
Say '  With profile HMR enabled the new bundle joins the running composition and'
Say '  a page refresh is enough. Without HMR, restart the DSH process.'
Say ''
Say '  The list appears at the bottom-left of the primary screen as soon as an'
Say '  ask_user_question / exit_plan_mode call arrives or an agent calls'
Say '  notify_user. Collapse it with the dash in its header; the tray icon'
Say '  reopens it.'
