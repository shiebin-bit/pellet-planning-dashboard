[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($env:CI -ne 'true' -or $env:GITHUB_ACTIONS -ne 'true' -or [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
  throw 'This destructive installer check may run only on a disposable GitHub Actions runner.'
}

$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd([IO.Path]::DirectorySeparatorChar)
$testRoot = [IO.Path]::GetFullPath((Join-Path $runnerTemp ("mp-upgrade-" + [guid]::NewGuid().ToString('N'))))
$installDir = Join-Path $testRoot 'custom folder'
$sentinel = Join-Path $testRoot 'private-data-sentinel.txt'
$desktopLink = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)) 'Millplan.lnk'
$startMenuLink = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)) 'Millplan.lnk'
$installer = @(Get-ChildItem (Join-Path $PSScriptRoot '..\output\installer\Millplan-Setup-*.exe') -File)

if ($installer.Count -ne 1) { throw "Expected exactly one built Millplan installer, found $($installer.Count)." }
if ($installDir -match '(?i)Millplan') { throw "The regression path must not contain 'Millplan': $installDir" }
if (Test-Path -LiteralPath $desktopLink) { throw "Pre-existing desktop shortcut makes this isolated check unsafe: $desktopLink" }
if (Test-Path -LiteralPath $startMenuLink) { throw "Pre-existing Start menu shortcut makes this isolated check unsafe: $startMenuLink" }

$existingInstall = @(
  @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  ) | ForEach-Object { Get-ItemProperty $_ -ErrorAction SilentlyContinue } |
    Where-Object {
      $_.PSObject.Properties.Match('DisplayName').Count -ne 0 -and $_.DisplayName -like 'Millplan*'
    }
)
if ($existingInstall.Count -ne 0) { throw 'A pre-existing Millplan installation makes this isolated check unsafe.' }

function Assert-UnderRunnerTemp([string] $Path) {
  $resolved = [IO.Path]::GetFullPath($Path)
  if (-not $resolved.StartsWith($runnerTemp + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to operate outside RUNNER_TEMP: $resolved"
  }
}

function Invoke-Installer([string[]] $Arguments) {
  $quotedArguments = ($Arguments | ForEach-Object {
    if ($_ -match '[\s"]') { '"' + $_.Replace('"', '\"') + '"' } else { $_ }
  }) -join ' '
  $startInfo = [Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $installer[0].FullName
  $startInfo.Arguments = $quotedArguments
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $process = [Diagnostics.Process]::Start($startInfo)
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw "Installer exited with code $($process.ExitCode)." }
}

function Get-ShortcutTarget([string] $ShortcutPath) {
  if (-not (Test-Path -LiteralPath $ShortcutPath)) { throw "Expected shortcut was not created: $ShortcutPath" }
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $null
  try {
    $shortcut = $shell.CreateShortcut($ShortcutPath)
    return $shortcut.TargetPath
  } finally {
    if ($null -ne $shortcut) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
  }
}

function Set-ShortcutTarget([string] $ShortcutPath, [string] $Target) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $null
  try {
    $shortcut = $shell.CreateShortcut($ShortcutPath)
    $shortcut.TargetPath = $Target
    $shortcut.Save()
  } finally {
    if ($null -ne $shortcut) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut) }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
  }
}

function Assert-InstalledExactly([bool] $ExpectDesktop = $true) {
  $expectedExe = Join-Path $installDir 'Millplan.exe'
  $nestedExe = Join-Path $installDir 'Millplan\Millplan.exe'
  if (-not (Test-Path -LiteralPath $expectedExe -PathType Leaf)) { throw "Millplan.exe was not installed at the exact /D path: $expectedExe" }
  if (Test-Path -LiteralPath $nestedExe) { throw "The updater nested the app below the requested /D path: $nestedExe" }
  if ((Get-ShortcutTarget $startMenuLink) -ne $expectedExe) { throw 'Start menu shortcut does not target the exact install path.' }
  if ($ExpectDesktop -and -not (Test-Path -LiteralPath $desktopLink)) { throw 'The default desktop shortcut was not created.' }
  if ((Test-Path -LiteralPath $desktopLink) -and (Get-ShortcutTarget $desktopLink) -ne $expectedExe) {
    throw 'Desktop shortcut does not target the exact install path.'
  }
  if (-not (Test-Path -LiteralPath $sentinel -PathType Leaf)) { throw 'The adjacent private-data sentinel was removed.' }
}

Assert-UnderRunnerTemp $testRoot
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
Set-Content -LiteralPath $sentinel -Value 'must survive installer upgrades' -Encoding UTF8

try {
  # --updated is the exact mode used by electron-updater. /D must remain last.
  Invoke-Installer @('--updated', '/S', '/currentuser', "/D=$installDir")
  Assert-InstalledExactly

  # Existing links must be rewritten to the current executable during update.
  $staleTarget = Join-Path $testRoot 'old-location\Millplan.exe'
  Set-ShortcutTarget $desktopLink $staleTarget
  Set-ShortcutTarget $startMenuLink $staleTarget
  Invoke-Installer @('--updated', '/S', '/currentuser', "/D=$installDir")
  Assert-InstalledExactly

  # An absent desktop link represents opt-out and must stay absent.
  Remove-Item -LiteralPath $desktopLink -Force
  Invoke-Installer @('--updated', '/S', '/currentuser', "/D=$installDir")
  Assert-InstalledExactly -ExpectDesktop $false
  if (Test-Path -LiteralPath $desktopLink) { throw 'Silent update recreated an opted-out desktop shortcut.' }
  Write-Host 'Verified exact update path, refreshed shortcuts, opt-out preservation, and adjacent private data.'
} finally {
  $uninstaller = Join-Path $installDir 'Uninstall Millplan.exe'
  if (Test-Path -LiteralPath $uninstaller -PathType Leaf) {
    $cleanup = Start-Process -FilePath $uninstaller -ArgumentList @('/S', '/currentuser') -Wait -PassThru -WindowStyle Hidden
    if ($cleanup.ExitCode -ne 0) { Write-Warning "Uninstaller cleanup exited with code $($cleanup.ExitCode)." }
  }
  Remove-Item -LiteralPath $desktopLink -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $startMenuLink -Force -ErrorAction SilentlyContinue
  Assert-UnderRunnerTemp $testRoot
  Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}
