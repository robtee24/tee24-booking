# Bring the windows of the launch-monitor software in front of the kiosk home screen.
#
# The kiosk home is a fullscreen window that has the foreground while it waits
# for GSPro, so an ordinary window opened by the launch-monitor program (a
# question, an error, an update prompt) appears BEHIND it where nobody can see
# or answer it (reproduced 7 Dec 2026 with a stand-in program). When GSPro has
# not appeared, the kiosk runs this so that whatever the program is asking is
# on screen.
#
# Output: one line per window raised, "name[pid] 'title' WxH". Exit code 0 always.
# Keep this file ASCII: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
param(
  # Process names (no .exe), comma separated.
  [Parameter(Mandatory = $true)][string]$Names
)
$ErrorActionPreference = 'SilentlyContinue'

Add-Type -Namespace Tee24 -Name RevealWin -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int idx);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
'@

$wanted = @{}
foreach ($p in (Get-Process -Name ($Names -split ',') -ErrorAction SilentlyContinue)) { $wanted[[uint32]$p.Id] = $p.ProcessName }
if ($wanted.Count -eq 0) { exit 0 }

# Collect first (front to back), then raise from the back so the order among them is kept.
$found = New-Object System.Collections.ArrayList
$h = [Tee24.RevealWin]::GetTopWindow([IntPtr]::Zero)
$guard = 0
while ($h -ne [IntPtr]::Zero -and $guard -lt 2000) {
  $guard++
  $procId = [uint32]0
  [void][Tee24.RevealWin]::GetWindowThreadProcessId($h, [ref]$procId)
  if ($wanted.ContainsKey($procId) -and [Tee24.RevealWin]::IsWindowVisible($h)) {
    $r = New-Object Tee24.RevealWin+RECT
    [void][Tee24.RevealWin]::GetWindowRect($h, [ref]$r)
    $ex = [Tee24.RevealWin]::GetWindowLong($h, -20)
    $w = $r.R - $r.L; $ht = $r.B - $r.T
    # Skip click-through overlays (WS_EX_TRANSPARENT) and windows with no size:
    # IDRA draws its badge in a transparent fullscreen window that is not a prompt.
    if ($w -gt 40 -and $ht -gt 40 -and (($ex -band 0x20) -eq 0)) {
      $t = New-Object System.Text.StringBuilder 256
      [void][Tee24.RevealWin]::GetWindowText($h, $t, 256)
      [void]$found.Add(@{ h = $h; text = ("{0}[{1}] '{2}' {3}x{4}" -f $wanted[$procId], $procId, $t.ToString(), $w, $ht) })
    }
  }
  $h = [Tee24.RevealWin]::GetWindow($h, 2) # GW_HWNDNEXT
}

for ($i = $found.Count - 1; $i -ge 0; $i--) {
  $win = $found[$i].h
  if ([Tee24.RevealWin]::IsIconic($win)) { [void][Tee24.RevealWin]::ShowWindow($win, 9) } # SW_RESTORE
  # HWND_TOP, SWP_NOSIZE | SWP_NOMOVE; then the keyboard, so a prompt can be answered.
  [void][Tee24.RevealWin]::SetWindowPos($win, [IntPtr]::Zero, 0, 0, 0, 0, 0x3)
  [void][Tee24.RevealWin]::SetForegroundWindow($win)
  Write-Output $found[$i].text
}
exit 0
