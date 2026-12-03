# Builds the Microsoft Store package (MSIX) from the files the Windows installer
# lays down, so the Store copy carries exactly what an installed JarvOS has: the
# app, the Visual C++ runtime next to it and the whisper/wakeword/piper folders.
#
# -SourceDir is that install folder. In CI: the MSI, unpacked with
# `msiexec /a <msi> /qn TARGETDIR=<dir>`; the script finds the folder that holds
# the app's .exe below it.
#
# The Store signs the package on upload, so nothing here needs a certificate. The
# identity values come from Partner Center (Product management -> Product identity)
# and are passed in as environment variables (repository variables in CI):
#   IDENTITY_NAME, PUBLISHER, PUBLISHER_DISPLAY_NAME
#
# -LayoutOnly writes the unpacked package folder without packing it. With Windows
# Developer Mode on, `Add-AppxPackage -Register <layout>\AppxManifest.xml` installs
# that folder as a packaged app for a local test.
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [string]$OutDir = "dist-msix",
  [switch]$LayoutOnly
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

foreach ($name in "IDENTITY_NAME", "PUBLISHER", "PUBLISHER_DISPLAY_NAME") {
  if (-not [Environment]::GetEnvironmentVariable($name)) { throw "$name is not set" }
}

# The Store wants four numbers with the last one 0: 1.14.2 -> 1.14.2.0.
$conf = Get-Content (Join-Path $root "src-tauri/tauri.conf.json") -Raw | ConvertFrom-Json
if ($conf.version -notmatch '^\d+\.\d+\.\d+$') { throw "unexpected version '$($conf.version)'" }
$version = "$($conf.version).0"

# The install folder is the one whose .exe is the app (not an uninstaller).
$exe = Get-ChildItem $SourceDir -Recurse -Filter *.exe |
  Where-Object { $_.Name -notmatch '^(uninstall|unins)' -and $_.Directory.Name -notmatch '^(whisper|wakeword|piper)$' } |
  Sort-Object { $_.FullName.Length } | Select-Object -First 1
if (-not $exe) { throw "no app .exe found below $SourceDir" }
$appDir = $exe.Directory.FullName

$out = Join-Path $root $OutDir
$layout = Join-Path $out "layout"
if (Test-Path $layout) { Remove-Item -Recurse -Force $layout }
New-Item -ItemType Directory -Force $layout | Out-Null
Copy-Item -Path (Join-Path $appDir "*") -Destination $layout -Recurse
Get-ChildItem $layout -Filter "uninstall*.exe" | Remove-Item -Force
New-Item -ItemType Directory -Force (Join-Path $layout "Assets") | Out-Null
foreach ($logo in "Square150x150Logo.png", "Square44x44Logo.png", "StoreLogo.png") {
  Copy-Item (Join-Path $root "src-tauri/icons/$logo") (Join-Path $layout "Assets/$logo")
}

# XML-escape the values: a Publisher is a distinguished name and may hold quotes.
function Escape([string]$s) { [Security.SecurityElement]::Escape($s) }
$manifest = Get-Content (Join-Path $root "src-tauri/msix/AppxManifest.template.xml") -Raw
$manifest = $manifest.Replace("{{IDENTITY_NAME}}", (Escape $env:IDENTITY_NAME)).
  Replace("{{PUBLISHER}}", (Escape $env:PUBLISHER)).
  Replace("{{PUBLISHER_DISPLAY_NAME}}", (Escape $env:PUBLISHER_DISPLAY_NAME)).
  Replace("{{EXECUTABLE}}", (Escape $exe.Name)).
  Replace("{{VERSION}}", $version)
if ($manifest -match '\{\{') { throw "unfilled placeholder in the manifest" }
[IO.File]::WriteAllText((Join-Path $layout "AppxManifest.xml"), $manifest)
Write-Output "layout: $layout ($($exe.Name), version $version)"
if ($LayoutOnly) { return }

# makeappx ships with the Windows SDK (preinstalled on the windows-latest runner).
$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter makeappx.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw "makeappx.exe not found (Windows SDK missing)" }
$msix = Join-Path $out "JarvOS_${version}_x64.msix"
& $makeappx.FullName pack /d $layout /p $msix /o
if ($LASTEXITCODE -ne 0) { throw "makeappx failed with exit code $LASTEXITCODE" }
Write-Output "package: $msix"
