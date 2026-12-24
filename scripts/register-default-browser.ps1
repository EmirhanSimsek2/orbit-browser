param(
  [switch]$OpenSettings
)

$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
$electronExe = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'
$iconPath = Join-Path $projectDir 'assets\orbit.ico'

if (-not (Test-Path -LiteralPath $electronExe)) {
  throw "Electron executable not found at: $electronExe. Run 'npm ci' first."
}
if (-not (Test-Path -LiteralPath $iconPath)) {
  throw "Icon not found at: $iconPath"
}

$appKey = 'OrbitBrowser'
$urlProgId = 'OrbitBrowserURL'
$htmlProgId = 'OrbitBrowserHTML'
$capabilitiesRel = "Software\Clients\StartMenuInternet\$appKey\Capabilities"
$clientRoot = "HKCU:\Software\Clients\StartMenuInternet\$appKey"
$capsRoot = "$clientRoot\Capabilities"
$urlProgRoot = "HKCU:\Software\Classes\$urlProgId"
$htmlProgRoot = "HKCU:\Software\Classes\$htmlProgId"

$launchBase = "`"$electronExe`" `"$projectDir`""
$launchWithTarget = "$launchBase -- `"%1`""
$iconValue = "$iconPath,0"

function Set-RegValue {
  param(
    [string]$Path,
    [string]$Name,
    [string]$Value
  )
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -Path $Path -Force | Out-Null
  }
  if ([string]::IsNullOrEmpty($Name)) {
    Set-Item -LiteralPath $Path -Value $Value | Out-Null
  } else {
    New-ItemProperty -LiteralPath $Path -Name $Name -Value $Value -PropertyType String -Force | Out-Null
  }
}

Set-RegValue -Path 'HKCU:\Software\RegisteredApplications' -Name $appKey -Value $capabilitiesRel

Set-RegValue -Path $clientRoot -Name '' -Value 'Orbit Browser'
Set-RegValue -Path "$clientRoot\DefaultIcon" -Name '' -Value $iconValue
Set-RegValue -Path "$clientRoot\shell\open\command" -Name '' -Value $launchBase

Set-RegValue -Path $capsRoot -Name 'ApplicationName' -Value 'Orbit Browser'
Set-RegValue -Path $capsRoot -Name 'ApplicationDescription' -Value 'Workspace ve sekme uyutma odaklı özelleştirilebilir masaüstü tarayıcısı'
Set-RegValue -Path $capsRoot -Name 'ApplicationIcon' -Value $iconValue
Set-RegValue -Path "$capsRoot\StartMenu" -Name 'StartMenuInternet' -Value $appKey

foreach ($scheme in @('http', 'https')) {
  Set-RegValue -Path "$capsRoot\URLAssociations" -Name $scheme -Value $urlProgId
}
foreach ($ext in @('.htm', '.html', '.shtml', '.xhtml', '.xht')) {
  Set-RegValue -Path "$capsRoot\FileAssociations" -Name $ext -Value $htmlProgId
}

Set-RegValue -Path $urlProgRoot -Name '' -Value 'Orbit Browser URL'
Set-RegValue -Path $urlProgRoot -Name 'URL Protocol' -Value ''
Set-RegValue -Path $urlProgRoot -Name 'FriendlyTypeName' -Value 'Orbit Browser URL'
Set-RegValue -Path "$urlProgRoot\DefaultIcon" -Name '' -Value $iconValue
Set-RegValue -Path "$urlProgRoot\shell" -Name '' -Value 'open'
Set-RegValue -Path "$urlProgRoot\shell\open\command" -Name '' -Value $launchWithTarget

Set-RegValue -Path $htmlProgRoot -Name '' -Value 'Orbit Browser HTML Belgesi'
Set-RegValue -Path $htmlProgRoot -Name 'FriendlyTypeName' -Value 'Orbit Browser HTML Belgesi'
Set-RegValue -Path "$htmlProgRoot\DefaultIcon" -Name '' -Value $iconValue
Set-RegValue -Path "$htmlProgRoot\shell" -Name '' -Value 'open'
Set-RegValue -Path "$htmlProgRoot\shell\open\command" -Name '' -Value $launchWithTarget

Add-Type -Namespace Win32 -Name Shell -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, int uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);'
[Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Output "Orbit Browser registered in HKCU for Windows Default Apps ($launchBase)."

if ($OpenSettings) {
  Start-Process 'ms-settings:defaultapps'
}
