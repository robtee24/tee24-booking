# Keep the keyboard on a kiosk modal for as long as the modal is on screen.
#
# The kiosk starts this when one of its modals opens and stops it when the
# modal closes; it also ends by itself once the window is hidden or gone.
#
# Why it is needed: Windows will not let a program take the foreground from
# another program that has just had input, and other windows take it while a
# modal is up. Both happen on the bays:
#   - Play shows the sign-in modal, then the launch monitor and GSPro open
#     their windows behind it and each takes the keyboard as it opens;
#   - the too-many-players modal opens just after the player clicked in GSPro
#     (Round Settings), so GSPro keeps the keyboard.
# The modal was on screen without the keyboard, and what was typed went to
# GSPro behind it: a phone number ending in Enter started the round instead
# (seen on the test PC, 11 Dec 2026). The mouse and the touch screen were not
# affected; a click on the modal gave it the keyboard.
#
# Electron cannot see this itself: BrowserWindow.isFocused() stays true while
# another program has the foreground. So this asks Windows directly.
#
# Prints one line each time it has to take the keyboard back.
# Exit codes: 0 the window is hidden or gone, or it gave up; 4 not a window.
# Keep this file ASCII: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
param(
  [Parameter(Mandatory = $true)][long]$Hwnd,
  [int]$PollMs = 150,
  # Something that takes the keyboard back this many times is not going to stop.
  [int]$MaxTakes = 12
)
$ErrorActionPreference = 'Stop'

Add-Type -Namespace Tee24 -Name FocusWin -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
'@

$win = [IntPtr]$Hwnd
if (-not [Tee24.FocusWin]::IsWindow($win)) { exit 4 }

function Say([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

function Test-Showing { return [Tee24.FocusWin]::IsWindow($win) -and [Tee24.FocusWin]::IsWindowVisible($win) }

function Test-InFront([int]$waitMs) {
  $until = (Get-Date).AddMilliseconds($waitMs)
  do {
    if ([Tee24.FocusWin]::GetForegroundWindow() -eq $win) { return $true }
    Start-Sleep -Milliseconds 25
  } while ((Get-Date) -lt $until)
  return $false
}

function Get-Owner([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return 'nothing' }
  $procId = [uint32]0
  [void][Tee24.FocusWin]::GetWindowThreadProcessId($h, [ref]$procId)
  try { return (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { return "pid $procId" }
}

$takes = 0
while (Test-Showing) {
  $front = [Tee24.FocusWin]::GetForegroundWindow()
  if ($front -ne $win) {
    if ($takes -ge $MaxTakes) { Say "gave up after $takes tries; $(Get-Owner $front) keeps taking the keyboard"; exit 0 }
    $takes++
    $from = Get-Owner $front
    [void][Tee24.FocusWin]::SetForegroundWindow($win)
    $how = 'set'
    if (-not (Test-InFront 200)) {
      # A tap of Alt counts as input, which is what earns the right to switch
      # (resources/park-home.ps1 does the same to hand the keyboard to GSPro).
      [Tee24.FocusWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
      [Tee24.FocusWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
      if (Test-Showing) { [void][Tee24.FocusWin]::SetForegroundWindow($win) }
      $how = if (Test-InFront 500) { 'set after alt' } else { 'refused' }
    }
    if (Test-Showing) { Say "keyboard taken back from $from ($how, $takes of $MaxTakes)" }
  }
  Start-Sleep -Milliseconds $PollMs
}
exit 0
