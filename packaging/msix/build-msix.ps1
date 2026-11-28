<#
.SYNOPSIS
  Builds FluxKit (Tauri exe + Explorer context-menu DLL) and packs it as an MSIX.

.DESCRIPTION
  Run on Windows 11 x64 with: Node.js, Rust (x86_64-pc-windows-msvc), Visual Studio C++ build
  tools and the Windows 10/11 SDK (for makeappx.exe / signtool.exe).

  Store upload: pass the Identity values from Partner Center > Product identity and upload the
  unsigned .msix (the Store signs it). Local install: add -Sign to self-sign with a dev certificate.

.EXAMPLE
  .\packaging\msix\build-msix.ps1 -Sign
.EXAMPLE
  .\packaging\msix\build-msix.ps1 -Sign -Arch arm64
.EXAMPLE
  .\packaging\msix\build-msix.ps1 -IdentityName "12345Contoso.FluxKit" -Publisher "CN=ABCD1234-..." -PublisherDisplayName "Contoso"
#>
[CmdletBinding()]
param(
    [string]$IdentityName = "FluxKit.Dev",
    [string]$Publisher = "CN=FluxKit Dev",
    [string]$PublisherDisplayName = "FluxKit",
    # Self-sign for sideloading (creates/reuses a code-signing cert whose subject = $Publisher).
    [switch]$Sign,
    # Bundle src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe as ffmpeg.exe (~80 MB; breaks the size budget).
    [switch]$WithFfmpeg,
    [switch]$SkipBuild,
    # Package architecture. Build on the matching machine (or with that target's MSVC tools installed).
    [ValidateSet("x64", "arm64")] [string]$Arch = "x64",
    [int]$MaxSizeMB = 15
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$outDir = Join-Path $root "target-msix"
$stage = Join-Path $outDir "stage"
$triple = @{ x64 = "x86_64-pc-windows-msvc"; arm64 = "aarch64-pc-windows-msvc" }[$Arch]

function Invoke-Checked([string]$exe, [string[]]$argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { throw "$exe $($argList -join ' ') failed with exit code $LASTEXITCODE" }
}

function Find-SdkTool([string]$name) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $kits = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
    if (Test-Path $kits) {
        $hit = Get-ChildItem $kits -Directory |
            Where-Object { $_.Name -match '^10\.' } |
            Sort-Object { [version]$_.Name } -Descending |
            ForEach-Object { Join-Path $_.FullName "x64\$name" } |
            Where-Object { Test-Path $_ } |
            Select-Object -First 1
        if ($hit) { return $hit }
    }
    throw "$name not found. Install the Windows SDK (Visual Studio Installer > Individual components > Windows 11 SDK)."
}

# ---------- Version: Store needs four parts with the last one 0 ----------
$conf = Get-Content (Join-Path $root "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
if ($conf.version -notmatch '^\d+\.\d+\.\d+$') { throw "tauri.conf.json version must be MAJOR.MINOR.PATCH, got '$($conf.version)'" }
$version = "$($conf.version).0"
Write-Host "FluxKit $version" -ForegroundColor Cyan

# ---------- Build ----------
if (-not $SkipBuild) {
    Push-Location $root
    try {
        # tauri-build embeds icons/icon.ico at build-script time; force it to rerun so a changed icon is picked up.
        Remove-Item (Join-Path $root "src-tauri\target\$triple\release\build\fluxkit*") -Recurse -Force -ErrorAction SilentlyContinue
        # tauri.cmd only exists when node_modules was installed on Windows (not copied from macOS/Linux).
        if (-not (Test-Path "node_modules\.bin\tauri.cmd")) { Invoke-Checked "npm" @("ci") }
        # --no-bundle: we only need the exe (frontend is embedded); MSIX packing happens below.
        Invoke-Checked "rustup" @("target", "add", $triple)
        Invoke-Checked "npm" @("run", "tauri", "--", "build", "--no-bundle", "--target", $triple)
        Invoke-Checked "cargo" @("build", "--release", "--target", $triple, "--manifest-path", "shell-ext\Cargo.toml")
    } finally { Pop-Location }
}

$exe = Join-Path $root "src-tauri\target\$triple\release\fluxkit.exe"
$dll = Join-Path $root "shell-ext\target\$triple\release\fluxkit_shell.dll"
foreach ($f in @($exe, $dll)) { if (-not (Test-Path $f)) { throw "Missing build output: $f" } }

# ---------- Stage package layout ----------
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage "Assets") | Out-Null
Copy-Item $exe, $dll -Destination $stage
foreach ($asset in @("StoreLogo.png", "Square44x44Logo.png", "Square150x150Logo.png")) {
    Copy-Item (Join-Path $root "src-tauri\icons\$asset") -Destination (Join-Path $stage "Assets")
}
# Unplated taskbar/Start icons; without them Windows draws the 44x44 logo on an accent-coloured plate.
Copy-Item (Join-Path $PSScriptRoot "assets\*.png") -Destination (Join-Path $stage "Assets")
if ($WithFfmpeg) {
    $ffmpeg = Join-Path $root "src-tauri\binaries\ffmpeg-$triple.exe"
    if (-not (Test-Path $ffmpeg)) { throw "-WithFfmpeg: $ffmpeg not found (see src-tauri/binaries/README.md)" }
    Copy-Item $ffmpeg -Destination (Join-Path $stage "ffmpeg.exe")
}

$manifest = Get-Content (Join-Path $PSScriptRoot "AppxManifest.xml") -Raw
$manifest = $manifest.Replace("{{IDENTITY_NAME}}", [Security.SecurityElement]::Escape($IdentityName))
$manifest = $manifest.Replace("{{PUBLISHER}}", [Security.SecurityElement]::Escape($Publisher))
$manifest = $manifest.Replace("{{PUBLISHER_DISPLAY_NAME}}", [Security.SecurityElement]::Escape($PublisherDisplayName))
$manifest = $manifest.Replace("{{VERSION}}", $version)
$manifest = $manifest.Replace("{{ARCH}}", $Arch)
if ($manifest -match '\{\{[A-Z_]+\}\}') { throw "Unfilled token in manifest: $($Matches[0])" }
[IO.File]::WriteAllText((Join-Path $stage "AppxManifest.xml"), $manifest, [Text.UTF8Encoding]::new($false))

# ---------- Resource index: lets Windows pick the targetsize/unplated icon variants ----------
$makepri = Find-SdkTool "makepri.exe"
$priConfig = Join-Path $outDir "priconfig.xml"
Invoke-Checked $makepri @("createconfig", "/cf", $priConfig, "/dq", "en-US", "/pv", "10.0.0", "/o")
Invoke-Checked $makepri @("new", "/pr", $stage, "/cf", $priConfig, "/of", (Join-Path $stage "resources.pri"), "/mn", (Join-Path $stage "AppxManifest.xml"), "/o")

# ---------- Pack ----------
$msix = Join-Path $outDir "FluxKit_${version}_${Arch}.msix"
$makeappx = Find-SdkTool "makeappx.exe"
Invoke-Checked $makeappx @("pack", "/o", "/h", "SHA256", "/d", $stage, "/p", $msix)

# ---------- Size budget ----------
$sizeMB = [math]::Round((Get-Item $msix).Length / 1MB, 2)
if ($sizeMB -gt $MaxSizeMB) {
    $msg = "Package is $sizeMB MB, over the $MaxSizeMB MB budget."
    if ($WithFfmpeg) { Write-Warning "$msg (expected with -WithFfmpeg)" } else { throw $msg }
} else {
    Write-Host "Package size: $sizeMB MB (budget $MaxSizeMB MB)" -ForegroundColor Green
}

# ---------- Optional self-signing for local install ----------
if ($Sign) {
    $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.Subject -eq $Publisher } | Select-Object -First 1
    if (-not $cert) {
        Write-Host "Creating dev certificate '$Publisher' in CurrentUser\My"
        $cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature `
            -FriendlyName "FluxKit dev signing" -CertStoreLocation "Cert:\CurrentUser\My" `
            -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
    }
    $signtool = Find-SdkTool "signtool.exe"
    Invoke-Checked $signtool @("sign", "/fd", "SHA256", "/sha1", $cert.Thumbprint, $msix)
    $cer = Join-Path $outDir "FluxKit-dev.cer"
    Export-Certificate -Cert $cert -FilePath $cer | Out-Null
    Write-Host ""
    Write-Host "Signed. To install, trust the dev certificate once (elevated PowerShell):" -ForegroundColor Yellow
    Write-Host "  Import-Certificate -FilePath `"$cer`" -CertStoreLocation Cert:\LocalMachine\TrustedPeople"
    Write-Host "then:"
    Write-Host "  Add-AppxPackage -Path `"$msix`""
}

Write-Host ""
Write-Host "MSIX: $msix" -ForegroundColor Green
