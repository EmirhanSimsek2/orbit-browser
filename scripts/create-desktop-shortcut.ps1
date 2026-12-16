$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Orbit Browser.lnk'
$projectDir = Split-Path -Parent $PSScriptRoot
$electronExe = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'
$iconPath = Join-Path $projectDir 'assets\orbit.ico'

$ws = New-Object -ComObject WScript.Shell
$shortcut = $ws.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $electronExe
$shortcut.Arguments = "`"$projectDir`""
$shortcut.WorkingDirectory = $projectDir
$shortcut.IconLocation = $iconPath
$shortcut.Description = 'Orbit Browser'
$shortcut.Save()

Write-Output "Created shortcut at: $shortcutPath"
