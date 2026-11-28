<#
.SYNOPSIS
  Runs the Windows App Certification Kit (the same checks the Store runs) on a built MSIX.

.DESCRIPTION
  Needs an elevated PowerShell and the Windows SDK's App Certification Kit.
  The package must be installable here: build with -Sign and trust the dev cert first,
  or let WACK install it as part of the run.

.EXAMPLE
  .\packaging\msix\validate-msix.ps1 -Path .\target-msix\FluxKit_0.1.0.0_x64.msix
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$Path
)

$ErrorActionPreference = "Stop"
$msix = (Resolve-Path $Path).Path

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw "The App Certification Kit needs an elevated (Run as administrator) PowerShell." }

$appcert = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\App Certification Kit\appcert.exe"
if (-not (Test-Path $appcert)) { throw "appcert.exe not found. Install the Windows SDK with 'Windows App Certification Kit'." }

$report = [IO.Path]::ChangeExtension($msix, ".wack.xml")
& $appcert reset | Out-Null
& $appcert test -appxpackagepath $msix -reportoutputpath $report
if ($LASTEXITCODE -ne 0) { throw "appcert.exe exited with $LASTEXITCODE" }

[xml]$xml = Get-Content $report
$overall = $xml.REPORT.OVERALL_RESULT
$failed = $xml.SelectNodes("//TEST[RESULT='FAIL']")
Write-Host "Overall: $overall" -ForegroundColor ($(if ($overall -eq "PASS") { "Green" } else { "Red" }))
foreach ($t in $failed) { Write-Host "  FAIL: $($t.NAME) - $($t.DESCRIPTION)" -ForegroundColor Red }
Write-Host "Full report: $report"
if ($overall -eq "FAIL") { exit 1 }
