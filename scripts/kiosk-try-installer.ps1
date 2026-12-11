# Would Windows start this kiosk installer on this PC?
#
#   powershell -ExecutionPolicy Bypass -File scripts\kiosk-try-installer.ps1 -Version 1.5.2
#   powershell -ExecutionPolicy Bypass -File scripts\kiosk-try-installer.ps1 -Path C:\some\Tee24-Bay-Kiosk-Setup-1.5.2.exe
#
# Run it on the test PC (Smart App Control is enforced there) for every new kiosk
# build BEFORE the release is promoted to "latest". The installers are unsigned,
# and Smart App Control refuses some builds and not others: it refused 1.5.1 and
# allowed 1.5.0. A kiosk that is offered a refused installer quits to install it
# and never comes back.
#
# Nothing is installed and nothing of the installer runs: Windows is asked to
# create the process suspended (which is where it decides) and the process is
# ended at once.
#
# With -Install (test PC only) it then installs the build the way the kiosk's
# own updater does and checks that the installed kiosk starts:
#
#   powershell -ExecutionPolicy Bypass -File scripts\kiosk-try-installer.ps1 -Version 1.5.4 -Install
#
# That second check matters as much as the first. Windows judges the installed
# kiosk .exe separately from the installer: for 1.5.3 it allowed the installer
# and refused the kiosk, which leaves a PC with no kiosk at all. If that
# happens, run the previous version's installer to put it back.
#
# Exit code 0 = allowed (and, with -Install, running), 1 = refused, 2 = could not tell.
param(
  [string]$Version,
  [string]$Path,
  [string]$Repo = 'robtee24/tee24-booking',
  [switch]$Install
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if (-not $Path) {
  if (-not $Version) { Write-Output 'Give -Version 1.2.3 or -Path <installer.exe>'; exit 2 }
  $dir = Join-Path $env:TEMP 'tee24-kiosk-try'
  New-Item -ItemType Directory -Force $dir | Out-Null
  $Path = Join-Path $dir "Tee24-Bay-Kiosk-Setup-$Version.exe"
  $url = "https://github.com/$Repo/releases/download/kiosk-v$Version/Tee24-Bay-Kiosk-Setup-$Version.exe"
  Write-Output "Downloading $url"
  try { Invoke-WebRequest -UseBasicParsing $url -OutFile $Path -TimeoutSec 600 } catch { Write-Output "Download failed: $($_.Exception.Message)"; exit 2 }
}
if (-not (Test-Path $Path)) { Write-Output "Not found: $Path"; exit 2 }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Tee24InstallerProbe {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO { public int cb; public string lpReserved; public string lpDesktop; public string lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll")]
  public static extern bool CloseHandle(IntPtr h);
  // 0 = Windows created the process (ended again before it ran). Otherwise the Win32 error.
  public static int Try(string path) {
    var si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(si);
    PROCESS_INFORMATION pi;
    const uint CREATE_SUSPENDED = 0x4;
    if (!CreateProcessW(path, null, IntPtr.Zero, IntPtr.Zero, false, CREATE_SUSPENDED, IntPtr.Zero, null, ref si, out pi)) return Marshal.GetLastWin32Error();
    TerminateProcess(pi.hProcess, 0);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
  }
}
'@

$sac = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
$sacText = switch ($sac) { 1 { 'enforced' } 2 { 'evaluation mode (blocks nothing)' } 0 { 'off' } default { 'unknown' } }
Write-Output "Smart App Control on this PC: $sacText"
Write-Output ("File: {0}  ({1:N0} bytes, sha256 {2})" -f $Path, (Get-Item $Path).Length, (Get-FileHash $Path -Algorithm SHA256).Hash)

$err = [Tee24InstallerProbe]::Try($Path)
if ($err -eq 0) {
  Write-Output 'ALLOWED: Windows would start this installer.'
  if ($sac -ne 1) { Write-Output 'Note: Smart App Control is not enforced here, so this says nothing about a PC where it is.' }
  if (-not $Install) { exit 0 }

  # Install it as the kiosk's updater would, then see whether the installed kiosk comes up.
  $appDir = Join-Path $env:LOCALAPPDATA 'Programs\tee24-bay-kiosk'
  $appExe = Join-Path $appDir 'Tee24 Bay Kiosk.exe'
  $uninstaller = Join-Path $appDir 'Uninstall Tee24 Bay Kiosk.exe'
  $was = (Get-Item $uninstaller -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
  $kiosk = { @(Get-Process | Where-Object { $_.Path -eq $appExe }) }
  Write-Output "Installing over $(if ($was) { "kiosk $was" } else { 'no kiosk' }) ..."
  & $kiosk | Stop-Process -Force -ErrorAction SilentlyContinue
  $started = Get-Date
  Start-Process $Path -ArgumentList '--updated', '/S', '--force-run'
  $now = $null
  $up = $false
  for ($i = 0; $i -lt 45 -and -not $up; $i++) {
    Start-Sleep -Seconds 2
    $now = (Get-Item $uninstaller -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
    # The same version being put back shows as the uninstaller having been rewritten.
    $replaced = (Get-Item $uninstaller -ErrorAction SilentlyContinue).LastWriteTime -ge $started
    $up = $replaced -and (& $kiosk).Count -ge 3
  }
  if ($up) { Start-Sleep -Seconds 8; $up = (& $kiosk).Count -ge 3 } # still there a moment later
  $exeErr = [Tee24InstallerProbe]::Try($appExe)
  Write-Output ("Installed kiosk: version {0}, .exe sha256 {1}" -f $now, (Get-FileHash $appExe -Algorithm SHA256).Hash)
  if ($up -and $exeErr -eq 0) {
    Write-Output 'RUNNING: the installed kiosk started. (It is on screen now; close it from its Settings if this PC should not show it.)'
    exit 0
  }
  if ($exeErr -eq 4551) {
    Write-Output 'REFUSED: the installer ran, but Smart App Control blocks the installed kiosk (error 4551). Do not promote this build.'
  } else {
    Write-Output "NOT RUNNING: the installer ran, but the kiosk did not come up (starting it gives error $exeErr). Do not promote this build."
  }
  Write-Output "This PC has no working kiosk now. Put the previous one back:  scripts\kiosk-try-installer.ps1 -Version $(if ($was) { $was } else { '<previous>' }) -Install"
  exit 1
}
if ($err -eq 4551) {
  Write-Output 'REFUSED: an Application Control policy (Smart App Control) blocked this file (error 4551). Do not promote this build.'
  exit 1
}
Write-Output "REFUSED: Windows would not start it (error $err). Do not promote this build."
exit 1
