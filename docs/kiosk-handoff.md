# Tee24 Bay Kiosk — handoff (read this first)

Written 26 Oct 2026 from a Cursor session on a Mac. The next session is expected on a Windows PC that can run GSPro and the Golfin Launcher. Read this file before asking the user to re-explain the kiosk.

Repo: [robtee24/tee24-booking](https://github.com/robtee24/tee24-booking). The kiosk is `bay-app/`. It is not in the tee24-golf marketing site.

## What the kiosk is

Electron app (`tee24-bay-kiosk`) that replaces the Golfin Launcher home screen on each bay PC.

- Starts at Windows login.
- **Play** starts the launch-monitor program and `GSPro.exe` together. The home screen hides while that GSPro process is running and comes back when it exits. **Ctrl+Shift+T** brings the home screen back over GSPro.
- Floating Help / Schedule / Export strip on the right edge while the launched GSPro process is running.
- Reservation behavior comes from `https://reservations.tee24.golf` (`/api/bay-app/status`). It stays inert unless the location has bay-app mode on in admin. Check-in is the member’s phone number. A warning modal fires 10 minutes before the next booking. Countdowns use server time.
- One computer per bay. Registering a second computer onto a bay returns `BAY_TAKEN` (409) unless the admin confirms a takeover (`force`), which deletes the previous device. Do not point a test PC at a bay that already has a live kiosk.
- Admin settings (gear, top-right) require an admin phone number only (no texted code since 3 Nov 2026 — see *Admin sign-in and IDRA tools*). Session lasts 30 minutes.
- Help content is the shared troubleshooting tree from the server (`/api/bay-app/help`), so copy changes do not need a reinstall.
- Export finds a GSPro “Export CSV” file on disk and sends it to the Tee24 app and/or email.

Default paths in `bay-app/src/main/store.ts`:

- GSPro: `C:\GSProV1\Core\GSP\GSPro.exe`
- IDRA II (GolfIn): `C:\Program Files\Sim Sports Corporation\IDRA\<version>\IDRAMonitor.exe` — resolved at runtime by `findIdraMonitor()`; 8.3.4 on bay 11 since 15 Nov 2026 (the saved path follows IDRA updates from kiosk 1.4.4, see below)
- SkyTrak: `C:\Program Files\SkyTrak\SkyTrak.exe`
- ProTee VX: `C:\Program Files\ProTee United\ProTee VX\ProTeeVX.exe`

## How GolfIn starts GSPro (verified 27 Oct 2026 on the test PC)

IDRA is **not** a Uneekor product. The launch monitor is the GolfIn **IDRA II**; the software publisher is Sim Sports Corporation. Earlier builds (≤ 1.1.0) shipped a Uneekor View path for IDRA that never existed on a bay PC, so Play started a bare GSPro with no launch monitor. `migrateSettings()` repairs that on first run of a newer build.

Process tree when the GolfIn Launcher's IDRA tile is clicked (GolfIn Launcher 10.3.1, IDRA 8.2.6, GSPro 3.1.6.20):

```
GolfInLauncher.exe
└─ IDRAMonitor.exe            (no arguments)
   ├─ GSPro.exe               (no arguments)
   └─ IDRA.exe                (connector; talks to GSPro over Open Connect)
```

- Starting `IDRAMonitor.exe` directly, with the GolfIn Launcher closed, produces exactly the same result. The kiosk does not need GolfIn running.
- The orange "IDRA" badge at the top of GSPro is GSPro's own connected-launch-monitor indicator. There is no separate overlay window from IDRA.
- `IDRAMonitor.exe`'s lifetime is **not** a reliable session signal. On the test laptop (no NVIDIA GPU) IDRA's camera process logs `CUDA is not available on this system`, `IDRA.exe` exits with code 400 two seconds after starting, and the monitor exits with it while GSPro keeps running. So `launcher.ts` polls `tasklist` for a `GSPro.exe` process every 2 s and treats *that* as the session, however GSPro was started (Play, GolfIn Launcher, shortcut). Play while GSPro is already running does not start a second copy.
- GSPro runs as a borderless popup window, not exclusive fullscreen.
- IDRA's own logs: `C:\ProgramData\Sim Sports Corporation\IDRA\logs\{idra,idra_monitor,cameras}`. GolfIn Launcher's: `C:\ProgramData\Sim Sports Corporation\GolfIn Launcher\Logs`.

API base: `https://reservations.tee24.golf`.

## Published build

Windows installer only (NSIS, x64, **per-user** since 1.2.0, unsigned). GitHub Actions workflow: `.github/workflows/kiosk-release.yml`. Tags look like `kiosk-v1.2.3`. **Since 1.5.2 the workflow publishes a pre-release; a build reaches the bays only when it is promoted to the latest release, after it has been tried on the test PC.** The steps are under "Kiosk 1.5.2 is the latest release" below. **Latest release: 1.5.9, promoted on 16 Dec 2026 at 2:06 PM ET on the owner's instruction, without the test-PC check (he was told it had never been run on Windows and chose to release, as with 1.5.8). 1.5.8 was promoted on 15 Dec at 6:37 PM ET the same way and the bays took it without one going dark or being blocked. 1.5.4 to 1.5.7 stay as pre-releases; 1.5.3 must never be promoted. The rule for the next build is unchanged: try it on the test PC first unless the owner says otherwise.**

### Auto-update (changed 27 Oct 2026)

The kiosk checks GitHub Releases on every launch — so on every PC restart — and blocks on the splash until the check finishes; an update downloads and installs before the home screen appears. If the check cannot complete (bay PC booted before the network was up) it retries every 2 minutes until one succeeds, then every 6 hours. A download found while someone is playing is held ("Update ready") and installs at the next idle close or the next periodic check that finds the bay free. `bay-app/src/main/updater.ts`. From 1.5.8 the home screen also shows **New Update Available** as soon as a later release is out, and anyone at the bay can press it to update at once (section "New Update Available, Out of Order" below).

**Why the install moved from per-machine to per-user.** 1.1.0 and earlier installed to `C:\Program Files` (perMachine). electron-builder then writes `isAdminRightsRequired: true` into `latest.yml`, and electron-updater launches the installer through `elevate.exe` — a UAC prompt on the secure desktop that nobody at a bay can click. The app has already quit by then, so the kiosk goes dark until the prompt times out and the logon task runs again. Per-user installs (`%LOCALAPPDATA%\Programs\tee24-bay-kiosk`) need no elevation, which is how Electron apps are meant to self-update.

Migrating a bay that still has the per-machine 1.1.0: the per-user installer does not touch the `C:\Program Files` copy, so either (a) let the old kiosk auto-update — it installs the per-user copy alongside, relaunches it, and the app re-points the logon task at the new exe (the old folder stays behind, inert; remove it via **Apps & features → Tee24 Bay Kiosk** when convenient) — or (b) on site: uninstall the old one (one UAC click), run the new installer. Settings (`%APPDATA%\tee24-bay-kiosk\tee24-bay-kiosk.json`) survive both. The Clarksville test PC was migrated by hand on 27 Oct. Note that the old 1.1.0 kiosks will auto-update **without** a UAC prompt because the *new* `latest.yml` has no `isAdminRightsRequired`.

Latest as of this note: **1.1.0**, published 23 Oct 2026.

- Page: https://reservations.tee24.golf/desktop-app
- File: https://github.com/robtee24/tee24-booking/releases/download/kiosk-v1.1.0/Tee24-Bay-Kiosk-Setup-1.1.0.exe

SmartScreen warns because the installer is not code-signed. Use **More info → Run anyway**. Leave the Golfin Launcher in Windows startup until Play is proven. Then remove Golfin from startup so the kiosk is the first screen.

Local source may be ahead of 1.1.0. The installer only contains what was tagged. `npm run release` inside `bay-app` builds `release/Tee24-Bay-Kiosk-Setup-*.exe` on a Windows machine. Dev loop on any OS: `npm run dev` in `bay-app`. Packaged kiosk mode is fullscreen; `TEE24_KIOSK_WINDOWED=1` makes a normal window.

## This Mac cannot finish the test

Cursor in the original session was on a Mac. GSPro and the Golfin Launcher are Windows programs. The kiosk starts them by `.exe` path (`bay-app/src/main/launcher.ts`). **Play** fails on macOS because those files do not exist. UI, settings, and poll behavior can be developed on the Mac. Stacking, real GSPro, and the Golfin modal cannot.

Installing Cursor on the bay PC is optional. It lets you edit `bay-app` there. Cursor does not talk to GSPro and cannot inject shots.

## Golfin’s hardware checks are not the kiosk’s

The Golfin Launcher wants an Intel i5 or higher, an NVIDIA GPU, and an IDRA launch monitor on USB. If the IDRA is missing it shows a modal telling the player to connect it, and that modal blocks GSPro.

The kiosk never checks CPU, GPU, or USB. Any Windows 10 or 11 PC can run the installer.

Do not patch Golfin, spoof a USB IDRA, or fake the GPU check. Those gates belong to Golfin. The tests below do not need them defeated.

### Notepad stand-in (lifecycle only)

In kiosk Settings → “What Play launches”, set GSPro to `C:\Windows\System32\notepad.exe`, clear the launch-monitor path, save, press Play.

Notepad opening hides the home screen and shows the right-hand strip. Closing Notepad brings the home screen back. That is the same signal the kiosk uses: “the process I spawned is still alive.” It does **not** reproduce Golfin’s topmost modal, GSPro’s graphics, the “Connected” badge, or a real ball-data session.

The launcher spawns the exe with no shell and no arguments, so a `.bat` file is a poor stand-in. Use a real `.exe` such as Notepad.

## Open concern: our modals must sit on top of Golfin’s

Golfin stays in the test because it is the program connected to GSPro, and its modals draw on top of GSPro. The kiosk’s unlock, 10-minute warning, Help, Schedule, and Export modals have to remain visible above that.

Window code is `bay-app/src/main/windows.ts`.

- **Home** is fullscreen (packaged: kiosk mode). It is not topmost. A Golfin dialog can appear over it.
- **Overlay** (unlock, upcoming, help, schedule, export) and the **toolbar** call `setAlwaysOnTop(true, 'screen-saver')`. On Windows every level above `normal` is the same `HWND_TOPMOST` band. The window that claimed it last is in front. The overlay re-asserts topmost when it is shown, and not on a timer after that.
- Exclusive-fullscreen GSPro can cover even a topmost window. Borderless windowed GSPro usually cannot.
- Help uses the same overlay window as the reservation modals. Help is the stand-in for the z-order test. It does not need a booking.

### How to test z-order

Do this on a bay PC where the Golfin Launcher already opens, on an empty bay. The “connect the IDRA” dialog is the window under test. The launch monitor does not need to be plugged in, and you do not need to get past that dialog into a round. A PC that cannot start Golfin at all cannot complete this test.

1. Leave Golfin in startup. Open it the normal way and leave the connect-IDRA dialog up. Leave GSPro where Golfin put it.
2. Install and open the kiosk. Assign the bay only if nothing is already registered to it.
3. Note whether Golfin’s dialog is still visible on top of the kiosk home screen.
4. Press **Help**. The Help card should cover Golfin.
5. Alt+Tab to Golfin, or click its dialog if any of it is still visible.

Pass: Help stays in front after Golfin is clicked. Fail: Golfin’s dialog comes back in front. If it fails, the next code change is to make the overlay take the screen back when it loses focus (blur / a short re-assert), not to bypass Golfin’s USB check.

## Export does not go through GSPro’s API

`bay-app/src/main/exports.ts` scans for a `.csv` from the last 36 hours, under 2 MB, in:

- Desktop (including OneDrive and Public Desktop)
- Documents, `Documents\GSPro`, OneDrive Documents
- Downloads
- the folder next to the configured GSPro exe, and an `Exports` folder beside it

The header must match at least three of: club, ball speed, carry, launch angle, back spin, club speed, smash, total, offline, spin axis. An “Average” row at the bottom is not counted as a shot. The newest matching file is preselected. Send goes to `POST /api/bay-app/export` on the live reservations server. The device must already be registered. “Send to my Tee24 app” needs a 10-digit phone (or a checked-in booking). Confirm in the Tee24 app under **Improve → Sync latest data**.

Sample file, save as `gspro-test.csv` on the Desktop:

```csv
Club,Ball Speed,Carry,Launch Angle,Back Spin,Club Speed,Total,Offline
Driver,158,265,12.1,2450,108,278,-4
7 Iron,120,168,18.4,6200,86,176,2
Pitching Wedge,98,125,24.0,8100,78,132,1
```

The kiosk should list it as about 3 shots. A success screen means export works. No GSPro process is required for this test.

## Screen reader: what GSPro is showing (added 27 Oct 2026)

GSPro has no API for "which screen am I on" or "how many players", so the kiosk reads the display. `bay-app/resources/screen-ocr.ps1` is a PowerShell worker that uses the built-in Windows OCR (`Windows.Media.Ocr`, no install, ~0.3 s per scan). `bay-app/src/main/screen.ts` spawns it while GSPro is running, scans every 2.5 s (paused while one of our own modals is up), and classifies the screen:

| Screen | Signal (OCR text) | Player count |
| --- | --- | --- |
| `setup` | header `ROUND SETTINGS` | rows with `Team / Color` minus `Empty Slot` dropdowns |
| `round` | top-right hole card `PAR 3..6`, or ≥2 `n yds` rows top-left | number of `… yds` rows in the top-left scoreboard |
| `range` | `DRIVING RANGE` / `SIDE SPIN` / `BACK SPIN`, without a hole card | — |
| `menu` | `WELCOME`, `SELECT COURSE` | — |

**From kiosk 1.5.6 the player count is read differently, and only a round is checked for too many players; see "Player count, screenshot with every alert, new wording (kiosk 1.5.6)" below.** The table and the next paragraph describe 1.5.2, which is what the bays run.

A kind has to be seen twice in a row before it counts. Verified against GSPro 3.1.6.20 at 1920×1200; a GSPro redesign that renames those labels will silently turn detection off (screen becomes `unknown`), it will not raise false alarms. **Settings → Test screen reader** on the kiosk runs one scan and shows what it saw. Scans run every 2.5 s on the menu / round settings / range / unknown screens, and back off to every 30 s once a round is under way and the player count is within the allowance (or not enforced); the first scan that shows another screen speeds it up again. Windows PowerShell's `ConvertTo-Json` leaves raw control characters (OCR sometimes emits BEL) that `JSON.parse` rejects — the script strips them and `screen.ts` retries once after stripping, otherwise every scan "times out".

Two features ride on this:

- **Export** in the toolbar is greyed out unless the screen is `range` (that is where GSPro writes shot CSVs).
- **Too-many-players enforcement.** `GET /api/bay-app/status` now includes `currentBooking.players.allowedPlayers` = 1 (booker) + max(membership guest allowance, guests declared on the booking) + every companion member added at the kiosk (1 + their own guest allowance). Non-member bookings have `allowedPlayers: null` and are not enforced. When the GSPro player count exceeds that on the `setup` or `round` screen, the overlay blocks with a modal (wording differs: setup says "your account only allows X players"; in-round says "exit now or be charged"). Options: **Other players are members** (phone entry → `POST /api/bay-app/players {action:'add-member'}`, repeatable, the allowance recomputes), **Remove a player** (setup; hides the modal for 30 s) / **Exit the game** (round; closes GSPro + IDRA + GolfIn and relaunches them exactly like Play, and reports the exit to the admin console with a timestamp, no charge), or tick the mandatory box and **Proceed / Continue**. Both Proceed and Exit create a `GuestViolation` (`POST /api/bay-app/guest-violation` with `action: 'PROCEEDED' | 'EXITED'`) and raise an admin notification (`bay.guest-violation`; WARN for proceeded, INFO for exited). Nothing is recorded. Admins see them under **Troubleshoot → Bay Alerts** for the location; the fee is `UNAUTHORIZED_GUEST_FEE_CENTS` (default 5000) and is **not charged automatically** — the alert is the record, billing is a manual step. Migration `20261027060000_bay_guest_violations`.

## Maintenance restart every Nth inactivity close (added 27 Oct 2026)

When the idle timer closes a session (GSPro and the launch monitor are shut and the kiosk returns home), `poller.ts` bumps `idleCloseCount` in the settings file. When it reaches `restartEveryIdleCloses` (default **4**, admin-editable under **Settings → Restart the PC every N inactivity closes**, `0` disables) the counter resets and the kiosk runs `shutdown.exe /r /f /t 30` and shows a full-screen "This computer is restarting" notice with a 30-second countdown. **Cancel — I'm about to play** runs `shutdown /a` and dismisses it. Only inactivity closes count; a member ending their own session or a schedule change does not. Changing the setting resets the counter.

Each restart is also an update check (see *Auto-update* above), so a bay is never more than one maintenance restart behind the latest release.

**Prerequisite: Windows must sign itself back in.** The kiosk starts from a logon-triggered scheduled task, so after a restart it only reappears once the Windows user is logged on. The Clarksville test PC has no auto-logon configured (`HKLM\...\Winlogon\AutoAdminLogon` is empty) — on that machine the restart would leave the bay at the Windows sign-in screen until someone types the password. Set up auto-logon (Sysinternals `Autologon.exe` stores the password encrypted, or the `AutoAdminLogon` / `DefaultUserName` / `DefaultPassword` registry values) before relying on this, or set the count to `0`.

## Admin sign-in and IDRA tools (added 3 Nov 2026, untested on the PC)

**Phone-only sign-in.** `POST /api/bay-app/auth` gained `action: 'sign-in'` — phone in, bay-admin JWT out, no OTP. The phone number is therefore the credential; mitigations are that the token only works against `/api/bay-app/*` from a bay PC behind the member door, and the route has a per-IP sliding window (20 attempts / 10 min, `ipWindowAllowed` in `lib/otp-throttle.ts`). The old `send-otp` / `verify-otp` actions are still served so kiosks ≤ 1.3.2 keep working until they auto-update. Renderer: `AdminLogin.tsx` is a single phone field → `kiosk.adminSignIn(digits)`.

**IDRA calibration and updates.** Both live inside the GolfIn Launcher's own Settings screen (which the kiosk normally hides). GolfIn has no command-line switch or deep link into either, so the kiosk does the next best thing — *maintenance mode*:

- **Settings → IDRA tools** has two tiles, *IDRA calibration* and *IDRA updates*. Each calls `admin:idraTool` (`bay-app/src/main/tools.ts`), which starts `GolfInLauncher.exe` (or a dedicated exe if one is set under *Advanced*), then `poller.beginMaintenance(...)`.
- In maintenance the home window hides, and the right-edge strip widens (`windows.setToolbarWide`, 280×320) to show a "Back to kiosk" card with the instruction *Settings → Calibration / Updates*. **Back to kiosk** (`admin:idraToolDone`) runs `tools.closeTools()` — polite `taskkill` on GolfInLauncher / IDRAMonitor / IDRA, forced after 2.5 s — **unless GSPro is running**, then `endMaintenance()` and home returns. Ctrl+Shift+T (home-forced) also clears maintenance. If a session starts (GSPro PID seen) maintenance clears itself.
- The tiles are disabled while `state.launcher.running` — the launcher would open behind GSPro and fight it for the launch monitor.
- `golfinLauncherPath` is auto-detected on first use (`findGolfinLauncher` in `store.ts`: Program Files, Program Files (x86), `%LOCALAPPDATA%\Programs`, `%LOCALAPPDATA%`, vendor folders "Sim Sports Corporation" / "GolfIn Launcher" / "GolfIn" first, depth 2). *Detect* re-runs it; *Browse* overrides. `idraCalibrationPath` / `idraUpdatesPath` are optional overrides in case IDRA ships its own calibrator/updater; blank = launcher.

**Verify on the PC:** (1) sign in with just a phone; a non-admin number gets "not on the Tee24 admin list". (2) Detect finds `GolfInLauncher.exe` — if not, note the real install path and add it to `findGolfinLauncher`. (3) Open calibration: launcher appears *in front* (home is hidden, so nothing should cover it), strip card shows on the right and stays on top of GolfIn's windows. (4) Does GolfIn immediately try to start GSPro/IDRAMonitor on launch? If so, maintenance will self-clear when the GSPro PID appears — we may need to suppress that (e.g. only auto-clear when the user did not just open a tool, or kill GSPro on Back). (5) Back to kiosk closes the launcher and home returns. (6) Does GolfIn's hardware check (IDRA USB) block the Settings screen itself? If it does, calibration needs the IDRA plugged in anyway, which is expected.

## Startup guide on the kiosk

**Setup Help → Setup walkthrough** is four illustrated steps (`bay-app/src/renderer/home/GuideArt.tsx`, inline SVG): the wall timer switch (ON/OFF, 5–60 min, 2H/4H), the projector remote, clicking Play on the kiosk, and the GSPro welcome tiles (Practice = range, Local Match = rounds, Challenges = contests; a note that Tournaments need the player's own GSPro account and Online Match links bays). Below that: a hitting-mat callout (hit from the back 2/3, no balls or white objects on or around the mat), the bay's admin notes, and a "Need a hand?" card that shows the location's phone number from **Admin → Location → Settings → Details → Phone** (`location.phone`, sent in `GET /api/bay-app/status`) with "press extension 1". If the phone is blank the card falls back to "the Tee24 number on your confirmation message".

## GSPro Open Connect is not a control API

Docs: https://gsprogolf.com/GSProConnectV1.html

GSPro listens on `127.0.0.1:921`. The launch monitor connects and **pushes** shot JSON (ball speed, spin, launch angles), heartbeats, and ready flags. GSPro replies `200` (shot received) or `201` (player handedness and current club). No authentication. One connector at a time. On a Tee24 bay that connector is already Golfin / Uneekor.

Open Connect does not list sessions, return shot history, write the Export CSV, launch GSPro, or move windows. Injecting made-up shots only draws ball flights inside a GSPro that is already running and waiting for a connector. It does not dismiss Golfin’s dialog and it does not create the file Export reads. Do not build a fake launch monitor for these tests.

## Troubleshooting without Cursor on the PC

The installed app is a normal Windows program.

- Play errors show on the home screen (usually `Not found: <path>`).
- Settings shows whether the GSPro and launch-monitor paths exist. **Test** next to each path launches that one program.
- Log: `C:\Users\<windows user>\AppData\Roaming\tee24-bay-kiosk\logs\main.log` (lower-case, hyphenated folder)
- Settings file in that same folder: `tee24-bay-kiosk.json` (device id, bay assignment, exe paths).
- Start at login: a per-user Task Scheduler task named **Tee24 Bay Kiosk** (immediate at logon). The HKCU Run entry is only used if the task cannot be registered. The Run entry alone left the Windows desktop visible for about 90 s after boot on the test PC.
- Lines tagged `[launcher]`, `[exports]`, or `[remote]` are the useful ones. Paste the tail of `main.log` back into Cursor on the Mac.

Remote desktop from the admin console is optional. On the kiosk: **Settings → Remote support → Install remote support agent** (MeshCentral, outbound only). Then the location’s **Troubleshoot** page can open that PC. Until an agent is reporting, a screenshot plus `main.log` is the path.

### Weekly course cleanup (kiosk 1.4.1, 4 Nov 2026)

Downloaded GSPro courses fill the bay drives. At the **first inactivity close after Monday 00:01 local**, the kiosk deletes everything in `C:\GSProV1\Core\GSP\Courses` except `Bootleggers_GSP`, `gsp_practicearea` and `multi_range_gsp`, then restarts Windows (same 30-second notice as the Nth-close restart; it also resets that counter). GSPro is already closed when the wipe runs. If the bay is unused all Monday, the cleanup happens at the first idle close later that week — it is "due" until it has run once since the most recent Monday 00:01, so the first idle close after installing 1.4.1 runs it too, whatever the day. `bay-app/src/main/maintenance.ts`; per-PC switch and a **Clean now** button in kiosk Settings → Launch paths; last run is stored as `lastCourseWipeAt` in the settings JSON. The folder's ACL gives Authenticated Users Modify, so no elevation is needed.

### Restart-notice watchdog (kiosk 1.4.2, 4 Nov 2026)

The maintenance restart is `shutdown.exe /r /f /t 30`. If anything aborts it afterwards (`shutdown /a`, a policy, or Windows refusing), the kiosk used to keep the "restarting" notice up indefinitely. `poller.ts` now clears `restartAt` and logs `[restart] still running 90s after the deadline` once the PC is still alive 90 s past the deadline, so the home screen comes back on its own. The staff **Cancel** on the notice still runs `shutdown /a` immediately.

### Customer lockdown and exit (kiosk 1.4.2, 4 Nov 2026)

Settings → **Lockdown & exit** (`bay-app/src/main/lockdown.ts`). Windows gives an app no way to swallow the Windows key or Ctrl+Alt+Del, so **Turn lockdown on** changes the registry through one elevated PowerShell (one UAC prompt), and **Turn lockdown off** reverses it exactly:

- Per-user policies, written under `HKU\<sid>` so they land on the signed-in user even if UAC asks for a different admin account: `Policies\System` `DisableTaskMgr`, `DisableLockWorkstation`, `DisableChangePassword`, `HideFastUserSwitching`; `Policies\Explorer` `NoLogoff`, `NoClose`, `NoWinKeys`. Effect: the Ctrl+Alt+Del screen only offers Cancel (no Task Manager, Lock, Sign out, Switch user, power) and the Win+letter shortcuts are dead. Immediate. (The `Policies` keys are ACL'd — even the owning user cannot write them without elevation, which is why the HKCU half also needs UAC.)
- `HKLM\SYSTEM\CurrentControlSet\Control\Keyboard Layout\Scancode Map` = `00000000 00000000 03000000 00005BE0 00005CE0 00000000` disables both Windows keys at the keyboard-driver level. Read at sign-in, so it applies after the next restart.
- The registry is the source of truth (status is read live; nothing is re-applied at kiosk start). Not covered: Ctrl+Esc (Start), Alt+Tab, physical power button. A complete lock-out would need Windows Assigned Access, which also blocks GSPro's windows.
- Same tab: **Close kiosk and go to desktop** (`admin:quit`, admin sign-in required) and **Restart kiosk**. The kiosk comes back at the next sign-in (scheduled task) or from the Start menu. The older "Quit to Windows" ghost button under App & updates does the same thing.

### League season one (kiosk 1.4.3, 4 Nov 2026)

- Created by migration `20261104190000_league_season_one` (only if no league is OPEN/ACTIVE): "Tee24 Winter League" on Clarksville, 16 weeks Mon 00:00 → Sun 23:59:59 local starting Mon 9 Nov 2026. Week 1 = **Pebble Beach**, due Sun 15 Nov; weeks 2–16 are "Course TBA" — set real courses in Admin → League → week → Save week. Championship Sat 6 Mar 2027 noon.
- Any week can be played ahead: `assertWeekOpen` no longer checks `opensAt`, only finalized/deadline. Scores stay hidden until that week's reveal as before.
- Kiosk: the home **League** tile is gone; the toolbar League button opens the submit flow, which starts with a "Week N - Course" picker (TBA weeks are listed but disabled). The server's check/submit reject the card unless the chosen week's course name is found in the OCR text (`courseOnCard` in `lib/league/ocr.ts`: filler words like Golf/Links/GL ignored, one-letter OCR slips tolerated). Placeholder detection is `isPlaceholderCourse` (empty, "TBA", "TBD", "Course TBA").
- Unverified: that GSPro's scorecard screen actually shows the course name. If real cards get rejected for "isn't for Pebble Beach", loosen `courseProblems` in `services/league.service.ts` (server-only, no kiosk release).

### IDRA update fallout, PC cleanup, sign out, walk-ins (kiosk 1.4.4, 15 Nov 2026 — tested on Clarksville bay 11 only before release)

What broke: IDRA updated itself from 8.2.6 to 8.3.4 and the kiosk kept starting the saved `…\IDRA\8.2.6\IDRAMonitor.exe`, which puts its outdated GolfIn plugin files back into GSPro. Result: GSPro crashing while starting and dropping back to home.

- **Saved IDRA path follows the newest installed version.** `migrateSettings()` in `store.ts` runs at boot and on every Play and logs `[store] migrated: launchMonitorPath …\8.2.6\… → …\8.3.4\…`. A path an admin pointed somewhere else on purpose is left alone.
- **Home steps aside only when GSPro's window is visible.** GSPro (Unity) creates its window hidden as soon as the process starts and shows it about 10 s later (measured: process 15:21:42.1, window visible 15:21:53.9). IDRA and IDRAMonitor put fullscreen transparent topmost windows up in between, so hiding home early shows the desktop through them. `waitForGsproWindow()` in `launcher.ts` runs one PowerShell that polls `Process.MainWindowHandle` (non-zero only for a visible window) every 200 ms for up to 60 s; log line `[launcher] GSPro window visible after N ms`. Do not use `tasklist /V` for this: it reports the hidden window's title (that was a same-day regression: "window up after 88 ms", then desktop, kiosk, GSPro). If the check cannot run, home waits a flat 12 s.
- **Home is placed under GSPro by Windows, not by hide/re-show.** The old `parkHomeBehind` hid home and re-showed it with `showInactive()`, which only looked right while GSPro's window appeared after the re-show: Windows puts a re-shown window on top, so once the kiosk waited for GSPro's window, home landed over GSPro (seen 16:26 on 15 Nov: GSPro started but the kiosk stayed in front). `resources/park-home.ps1` now gives GSPro the foreground and calls `SetWindowPos(home, insertAfter = GSPro)`; home is never hidden. Log line `[windows] home parked behind GSPro in N ms (… foreground=already|set|set after alt|refused)`. If the helper fails, home is hidden instead and a warning is logged.
- **Uninstaller** (`build/installer.nsh`): closes the running kiosk first and removes the "Tee24 Bay Kiosk" logon task, which is what kept bringing a half-removed kiosk back. Not exercised yet.
- **PC cleanup** (Settings → PC cleanup, admin sign-in; `resources/pc-setup.ps1` + `src/main/pcsetup.ts`): removes preinstalled Windows / Microsoft 365 / PC-maker apps in three ticked groups and applies gaming tuning (Game Mode on, Game DVR off, best-performance power mode, no sleep on AC, a larger pagefile on PCs under 12 GB RAM, search indexing / telemetry / maps / HP analytics services off, Edge background mode off, Windows suggestions off). One UAC prompt. Tuning is backed up to `C:\ProgramData\Tee24\pc-setup-backup.json` and **Undo tuning** restores it; removed apps come back from the Microsoft Store. Kept on purpose: NVIDIA, Xbox Game Bar and services, OMEN Gaming Hub, HP support, Store, Edge/WebView2, OneDrive, SysMain, Windows Update, Defender. The read-only status and a non-elevated refusal are tested; **the elevated apply and undo have not been run on any PC yet**.
- **Sign Out** (toolbar, under Export): one confirmation, then home comes up over GSPro and `closeSession('sign out')` closes GSPro, IDRA, IDRAMonitor and the GolfIn Launcher. Home shows "Signing out…" with Play disabled until the watcher confirms GSPro is gone. It does not touch the bay's reservation. `poller.signOut()`.
- **Today's schedule on home** (`home/TodaySchedule.tsx`): under the two tiles, refreshed every minute and when a session starts or ends; scrolls past six rows. Reservations that have ended are not listed, here or in the Schedule modal (whose "Previous day" button is disabled on today for the same reason).
- **Play asks first, at locations that opt in.** Admin → Location settings → Kiosk behavior → **Walk-in reservations at the bay** (`Location.bayAppWalkInBooking`, migration `20261115200000_bay_walk_in_booking_toggle`, off by default, independent of "Enable bay kiosk"). With it on, Play calls `GET /api/bay-app/walk-in` and the server (`services/bay-walkin.service.ts`) answers one of:
  - `launch`: a reservation is already running on the bay (or the switch is off) — start GSPro.
  - `confirm`: someone has the bay within 30 minutes — "Chris B. has this bay booked at 4:30 PM. Are you sure you would like to continue?"
  - `walkin`: bay is free — pick a duration (30-minute steps up to 3 hours or the location's shorter maximum, cut off at the next reservation), enter a phone number, and `POST /api/bay-app/walk-in` creates the booking from now, already checked in.
  - Walk-in bookings have `firstName = "Walk-in"`, empty `lastName` and `email`, the phone in E.164, and no `memberId`. No confirmation text or email is sent, guest limits and opening hours are not checked. Filling in the member's name and email from the phone number is the planned follow-up.
  - Play never blocks on this: offline, a server without the endpoint, a timeout (6 s) or a 5xx all start GSPro without asking. A 409 (someone booked the bay while the player was choosing) re-asks with the new picture.
  - Server logic has unit tests (`services/bay-walkin.service.test.ts`, mocked database). It has not run against the real database: that needs a deploy.

### Strip drift and collapse, play detection, Play failures (kiosk 1.4.5, 7 Dec 2026 — tested on the Clarksville test PC only; no bay was reachable)

Three field reports. No bay has the remote-support agent, so there were no bay logs: 1 and 2 were reproduced on the test PC (real GSPro 3.1.6.20 + IDRA 8.2.6, 1920×1200 at 125 %); 3 could not be.

**1. The in-game strip wandered toward the middle of the screen.** `positionToolbar()` read `win.getSize()` and fed it back through `setPosition()` on every state publish. At fractional display scaling Electron reports a frameless window slightly larger than requested, so each call grew the window about a pixel; the buttons were centred in it, so they crept left with it (reproduced: 95 px → 628 px wide in 400 calls). `evaluate()` also published every second until the first successful server poll, so a bay that booted offline grew the strip by a pixel a second.

- `toolbarTarget()` in `windows.ts` now computes the bounds from constants and the work area only, `positionToolbar()` does nothing unless the target changed or the window is found more than 8 px away from it (then it logs `[windows] toolbar found at …; putting it back`), and display changes re-apply it. The buttons are pinned to the top-right of the window in CSS. The every-second publish is gone.
- The strip window is `focusable: false`, and it is only as tall as its contents (the transparent part of a window still swallows clicks meant for GSPro).
- **Collapse / expand.** A `Hide ›` handle at the top of the strip shrinks it to a 46×104 tab flush with the right edge (`‹ Menu`, or the reservation countdown when there is one); the tab brings it back. `kiosk:toolbarCollapsed` → `poller.setToolbarCollapsed()`, carried in `KioskState.toolbarCollapsed`. It resets to expanded for every new session. Reason it was asked for: the strip sits on top of GSPro's game menu, course filters and minimap.
- Check: `electron tools\repro\toolbar-fixed.js` on the test PC drives the real `dist/main/windows.js` through 1000 publishes, 300 forced sets and 200 layout cycles and compares bounds.

**2. "Doesn't detect play, keeps going back to home until the machine restarts."** That is the inactivity close firing on people who are playing, every `idleCloseMinutes`, until the 4th close triggers the maintenance restart. Idle was mouse/keyboard input only (`powerMonitor.getSystemIdleTime()`), and a round needs neither: the launch monitor delivers the shots.

- **Play is now read off the screen** (`screen.ts`, "Play detection"). The OCR worker returns a 96×54 thumbnail with every scan, plus a cheap `look` command (capture only) used every 5 s while OCR is backed off mid-round. Two signals, both only while the screen is `round` or `range` (or was within the last 90 s — the HUD disappears during ball flight):
  - *view changed*: ≥ 2 % of thumbnail cells moved by more than 12 brightness levels between two consecutive looks. Measured on the test PC: a tee or the range sitting idle 0.0–0.1 %, GSPro's game menu opening 5 %, a camera move (hole flyover) 70–80 %.
  - *range numbers changed*: the digits OCR reads left of the strip, compared between readings that were each seen twice running (so one misread scan is not a shot). The range camera does not move, so the thumbnail alone would miss shots there.
  - The right-hand 10 % of the screen (our strip and its countdown) is ignored, nothing is compared across one of our own modals, and the main menu never counts even though its flyover background moves constantly (8–18 % per look).
- `evaluateIdle()` uses `min(input idle, time since play was seen, time since a reservation prompt, time since the session started)`. Log lines: `[play] play seen on screen (view changed 58%; …)` (at most one per 5 min) and `[idle] no input for 624s, but play was seen on screen 12s ago; keeping the session open` (at most one per 10 min). The close line now says what it knew: `[idle] nothing for 600s (limit 600s; last input …, last play on screen …, screen round); closing the session`.
- The idle clock starts no earlier than the session. 1.4.4 closed GSPro instantly, with no warning, when a session appeared while Windows had already been idle longer than the limit (kiosk restarted beside a running GSPro, or GSPro started from the GolfIn Launcher).
- **Not verified with a real shot.** The test PC has no launch monitor, so the view-change signal was exercised with GSPro's own flyover and with a window that changes the picture without generating input. The range-numbers signal has never fired in a test: all that was checked is that an idle range produces no play (it closed at exactly the limit), and likewise the main menu. If a bay still gets "Still playing?" mid-round on 1.4.5, its `main.log` will show whether `[play]` lines appear at all.
- If GSPro changes its HUD so the screen reader no longer recognises a round, play detection goes quiet and the kiosk is back to input-only idle (the 1.4.4 behaviour), it does not keep bays open forever.
- **Keyboard goes back to GSPro when a modal closes.** Windows left the foreground with the kiosk's hidden overlay window after Help / Schedule / "Still playing?" closed, so GSPro's keyboard shortcuts were dead until someone clicked the game. `applyWindows()` now re-runs `park-home.ps1` on every modal close (`foreground=set`; measured 0.9 s from the modal closing to GSPro in front). The script polls for the result, because `SetForegroundWindow` takes effect a moment after it returns and a single check reported `refused` for activations that had worked. It also restores GSPro if it is minimized; that branch has not been exercised.

**3. One bay: Play does nothing, even after a restart.** Cause unknown — that bay's `main.log` is what would say. What 1.4.4 did there is known: when GSPro did not appear within 45 s the tile silently went from "Starting GSPro…" back to "Play" (`launcher.lastError` was set but never drawn), and each further Play started another IDRAMonitor beside the previous one.

- Home now shows the reason (`Home.tsx` reads `state.launcher.lastError`; it clears after 10 minutes or on the next Play).
- The reason is specific: `GSPro did not start: the launch monitor software (IDRAMonitor 8.3.4) closed straight away | after N seconds without opening it (code 2). Press Play to try again.`, or `GSPro has not opened yet: … is running but has not started it. If it is asking for something, its window is now in front of this screen. …`. `main.log` gets `[launcher] GSPro never appeared after Play: …` with the monitor's pid / exit code / lifetime, the installed IDRA versions, the version GolfIn has active (`C:\ProgramData\Sim Sports Corporation\SoftwareVersions.xml`) and every session process with its window title.
- A monitor that has already exited is not waited on for the full 45 s: 10 s after it is gone with no GSPro (`LM_GONE_WAIT_MS`) the failure is shown.
- **A window the launch-monitor software opens can end up behind home, where nobody sees it.** Home is fullscreen and `showHome()` focuses it on every publish while there is no session, so an ordinary window from IDRAMonitor (an error, an update prompt) is buried the next time anything changes. Reproduced with a stand-in program; whether this is what the stuck bay has is not known. When GSPro has not appeared and the monitor is still running, and again each time Play is pressed in that state, `resources/reveal-windows.ps1` raises the visible, non-click-through windows of IDRAMonitor / IDRA / GolfInLauncher (log: `[launcher] GSPro has not appeared: brought in front of the home screen: IDRAMonitor[1234] 'title' WxH`). `launcher.lmNeedsAttention` then makes `showHome()` skip the focus until the monitor exits, Play is pressed or GSPro shows up.
- A launch monitor that is still running without GSPro is never doubled: Play waits on it for up to 3 minutes (`LM_RESTART_AFTER_MS`; IDRAMonitor checks GolfIn's update feed at every start), after that the next Play closes it and starts a fresh one.
- If the newest IDRA folder fails to bring GSPro up and GolfIn's active version is a different installed folder, the next Play tries that one (`idraCandidates()`; in memory only, a kiosk restart goes back to newest-first). Newest stays the first choice on purpose: it is not known that every IDRA update keeps `SoftwareVersions.xml` current, and starting an outdated IDRAMonitor is what broke GSPro in November.
- Things seen on the test PC that may matter on that bay: IDRAMonitor and IDRA.exe are killed when the kiosk process exits (Node puts children it starts in a kill-on-close job; GSPro, started by IDRAMonitor, survives), and IDRAMonitor contacts `updates.simsportscorporation.com` before it launches the game.

### In-game strip stops taking clicks (kiosk 1.4.7, 10 Dec 2026 — broken in 1.4.5 and 1.4.6; tested on the Clarksville test PC only, no bay was reachable)

Field report: on a number of bays nobody can click the buttons once GSPro is up. Reproduced on the test PC with the installed 1.4.6, real GSPro 3.1.6.20 and IDRA 8.2.6. No bay log was available.

**What happens.** The strip's buttons light up under the mouse and show their tooltips, but a click does nothing, and the strip's rectangle also swallows clicks meant for whatever GSPro draws under it. The rest of GSPro's screen is not covered by any kiosk window (Windows names GSPro as the window under the middle of the screen; GSPro's own buttons were not clicked in the test). The Ctrl+Shift+T staff shortcut does not go through the strip, so it should still bring the home screen back; that was not tried in this state.

**Cause.** The 1.4.5 change that made the strip `focusable: false`. A Chromium window has an inner input window (`Chrome_RenderWidgetHostHWND`). Chromium hides it when the window is hidden or when it decides the window is covered by another one, and for these windows it does not show it again afterwards. With the inner window hidden, clicks land on the outer window; a window that cannot be activated throws them away (a focusable one, like the modal window or the 1.4.4 strip, does not, which is why this never showed before). Two things put the strip in that state:

1. **The session ending.** `hideToolbar()` hid the strip and the next session showed the same window again. So the strip worked in the first session after the kiosk started and in none after it. (`captureScorecard()` in `league.ts` hides and re-shows it too.)
2. **Any modal.** The fullscreen modal window covers the strip. So the strip was dead from the first Help / Schedule / League / Export / Sign Out, until the kiosk restarted. The modals the kiosk puts up by itself ("Still playing?", the reservation prompts) use the same window, so they should do the same; only Help was tried.

The z-order was checked and is not the cause: IDRAMonitor's fullscreen always-on-top window does end up above the strip, but raising the strip above it changed nothing.

**Fix.**

- `windows.hideToolbar()` destroys the strip's window; `showToolbar()` builds a new one, exactly as it did for the first session. The collapsed / countdown state lives in the main process, so nothing is lost.
- `index.ts` starts Chromium with `disable-features=CalculateNativeWinOcclusion`, so it never treats a kiosk window as covered. Kiosk CPU during a session was the same with and without it (about 1 % of one core, 30 s samples on GSPro's main menu).

**Checks** (test PC, both drive the real `dist/main/windows.js` and press the strip's Hide handle with real mouse input; `tools\repro\click-at.ps1` is their helper):

- `electron tools\repro\toolbar-clicks.js --user-data-dir=<scratch>`: strip up, click, strip down, several times. 1.4.6: first click arrives, the rest do not (`inner=hidden`). 1.4.7: all arrive.
- `electron tools\repro\strip-modal.js --user-data-dir=<scratch>`: strip up, modal window up and away, click. It turns occlusion tracking off only if `dist/main/index.js` does, so it fails if that line is lost; `--with-occlusion` shows the fault.
- `tools\repro\clicktest.ps1 -Sessions 3 -Modal [-KioskProc electron]`: the same against real GSPro started through IDRAMonitor, beside a running kiosk. 1.4.7 run from source: 3 sessions, 6 strip clicks each (2 on arrival, 2 after each of two Help modals), all worked. The released 1.4.7 passed the same run after the test PC's installed kiosk (registered as Clarksville bay 8) had updated itself to it at its next start.

**Not verified:** a touch screen or a real bay; the league scorecard capture (it now rebuilds the strip mid-session; same code path as a new session, not run); the admin "Back to kiosk" card.

**Seen while testing, not changed:** closing a modal in the first seconds after GSPro's window appears (it is still loading) makes Windows mark GSPro "Not Responding" for a few seconds, because the kiosk hands it the keyboard at that moment. Windows drops scripted input while that lasts, so the test scripts cannot say whether the strip works during those seconds; `clicktest.ps1` reports such clicks as `NO RESULT` rather than as failures. GSPro recovered by itself each time.

Also seen, not changed: a modal that is still open when the session ends is still open, over the strip, when the next session starts (the strip is not clickable under a modal, by design). It happened when the test script failed to close Help.

**Released 10 Dec 2026** (`kiosk-v1.4.7`). **Bays still on 1.4.5 / 1.4.6** get it at their next kiosk start, or from the 6-hourly check once the bay is free; until then, restarting the kiosk gives a working strip until the first modal or the end of the first session, whichever comes first.

### Phone sign-in, reservation locks, guest limits (kiosk 1.5.0, 11 Dec 2026 — tested on the Clarksville test PC only; switches still OFF)

Committed on top of `c0fc0bf` (11 commits had landed on `main` since the work began: no conflicts, five files touched by both sides merged cleanly; afterwards `tsc`, 373 tests, a production `next build` and the 70 API checks all passed on the merged code). The server part deploys with the push to `main`; the kiosk is tagged `kiosk-v1.5.0`. **Nothing is switched on at either location yet.** The owner's instruction: once it is released, switch every kiosk switch on at both locations — after every bay has updated to 1.5.0 (see "Before switching on").

**What it does**

- Home screen: "Download the Tee24 Mobile App" banner above Play / Setup Help (app icon, two QR codes, App Store and Google Play badges).
- Play starts GSPro and at once shows a phone-number modal over it. Nobody signs in for 3 minutes, or Cancel: GSPro closes again. Unknown number or no active membership: refused, with QR codes to join or buy a day pass.
- Free bay: the member picks how long and the server creates a reservation from now. Then a summary: how many may play, "Add another member" (their allowance is added), "Add a guest for $25" (invoice on the member), the $50 notice.
- One kiosk per member. Admins and plans marked "No guest limit at the bay" (the PGA plan) unlock anything and are never counted. (Tightened the same day, see "Booking rules at the kiosk" below.)
- Reservations: heads-up modal 5 minutes before, lock at the start (a round in progress stays open behind it), 10 minutes to enter the number on the reservation, then the reservation is cancelled (if the location switch is on) and the bay opens. No idle close while any of these prompts is up.
- Screen watcher: more players in GSPro than allowed → modal asking for another member's number, "Add an additional guest for $25", or "Additional players are authorized" (records a violation for manual review; **nothing charges the $50 automatically**. The notice reads "Unauthorized guests are charged $50 each"; the word "automatically" was taken out at the owner's request).
- **A bay holds 8 players at the kiosk** (`BAY_MAX_PLAYERS` in `bay-session.service.ts`): GSPro's local match has 8 player slots. Paid guests can be added up to that. The member app still books against its own limits (`BAY_PARTY_LIMIT` 5 people, `MAX_EXTRA_GUESTS` 3 single / 5 group in `mobile-booking*.service.ts`), and a league scorecard still takes 5 players; neither was changed. On GSPro's Round Settings screen the kiosk strip sits over the right edge of slots 4 and 8 (the remove "x" of slot 8 is partly under it; Hide collapses the strip) — left as it is.
- The guest fee is **$25 per guest**. With two or more players not covered the button reads "Add 2 guests for $50 ($25 each)" and the confirmation "Yes, charge $50 to Bob"; the kiosk sends `count` with `add-guest` and the server writes one invoice with that quantity. More guests than the bay has room for (8 players): refused, nothing billed.
- **Nobody is signed out when their own reservation ends.** They keep playing, still signed in and still held to their player allowance (guests can still be added and are billed to the ended reservation), until the next reservation on the bay: its 5-minute heads-up, then its lock. When the next holder signs in, the previous session ends as `REPLACED`. The summary after sign-in says so ("After that you can keep playing until the next reservation on this bay").
- **No session timer.** The chip at the bottom of the strip (and on the home screen) counts down to the **next reservation on the bay**: "Next reservation 1:14:16", `4:42` under an hour, "1h 10m" in the collapsed tab. No reservation in the next 24 hours: no chip. While the bay is locked it reads "Sign in by". The status route sends this as `nextReservation` (first booking starting within 24 h that is not the signed-in member's own); `nextBooking` is still only sent inside the warning window, and a 1.5 kiosk against an older server falls back to it.
- **The strip has no Schedule button** (Hide / Help / League / Export / Sign Out / countdown; `TOOLBAR_STRIP` height 404). The home screen keeps its Schedule button and today's list.
- Sign Out in the strip: confirm, close GSPro / launch monitor / GolfIn, home screen, member signed out. Signing out, the idle close and GSPro exiting all end the member's running reservation (staff and added members never release one).

**Server:** `services/bay-session.service.ts` (+ 42 tests), `app/api/bay-app/session/route.ts`, migration `20261211090000_bay_sessions`, status / check-in / guest-violation routes, location switches (`bayAppEnabled`, `bayAppWalkInBooking` → sent to the kiosk as `bayAppSignIn`, `bayAppGuestEnforcement`, `bayAppAutoCancelOnTimeout`, unlock 10 min, warning 5 min), plan option "No guest limit at the bay". Pushing to `main` deploys and runs the migration on production.

**Kiosk:** `poller.ts` (session state, sign-in / lock / players / idle order), `overlay/SignInFlow.tsx`, `overlay/PlayersFlow.tsx`, `shared/PhonePad.tsx`, `home/AppBanner.tsx`, `windows.ts`, `resources/focus-window.ps1`, `resources/park-home.ps1`.

**Things that bit during testing, and why the code looks the way it does**

- *The keyboard went to GSPro behind the modal.* Electron's `isFocused()` keeps saying true while another program has the foreground, Windows refuses `focus()` right after a click in another program, and the kiosk's own `park-home.ps1` gave GSPro the keyboard when its window appeared. A typed phone number ending in Enter started the round behind the players modal. Fix: `focus-window.ps1` runs for as long as a modal is up, watches the real foreground window and takes it back (with an Alt tap when Windows refuses); `park-home.ps1 -KeepForeground` while a modal is up. The log shows each take: `[windows] modal: keyboard taken back from GSPro (set after alt, 1 of 12)`.
- *That keeper must not run for the idle and restart countdowns.* Its Alt tap counts as input, so the "Still playing?" warning reset the idle clock it was counting down, vanished after one second, and came back every 30 s: the bay never closed. `showOverlay(false)` for `idle` and `restart`.
- `PhonePad` reads keys from the window, not from an input field, and its buttons never take focus: after tapping a keypad button, typed digits were ignored and Enter pressed the last button again.
- The strip is a new window each session and opens on top: the modal is raised over it again (`moveTop()`), or the strip's buttons sat undimmed over the sign-in modal.
- The "Yes, charge $25" button is on the right; "No" is where the first tap landed, so a double tap cannot charge.
- *Outages.* Play while offline: no sign-in, the session just plays. A reservation lock while offline used to keep the holder out for the whole 10 minutes; now the lock opens on the number entered and that number is checked when the server answers again (`verifyProvisional` in `poller.ts`): right number → normal sign-in, wrong number → the lock comes back (past the unlock window: the Play sign-in prompt instead).

**How it was tested** (nothing touched production): a local Postgres and `next dev` on `127.0.0.1:8787` with seeded members, the kiosk run from source with its own data folder (`--user-data-dir`), real GSPro 3.1.6.20 and IDRA 8.2.6, mouse and keyboard driven on screen. `tools\pg\` on the test PC holds the helpers (`steer.js` to add reservations and sessions, `api-test.js` = 70 HTTP checks, `freeze.ps1` to suspend the local server as an outage). All eight requested items were exercised end to end, plus: the one-kiosk rule, wrong numbers, admin and PGA unlock, no-show auto-cancel at 10 minutes, idle close (with the limit set to 1 minute), kiosk restart beside a running session, and the two outage cases. The later four changes (per-guest fee, staying signed in past the end, no Schedule button, next-reservation countdown) were run the same way: 3 players against an allowance of 1 → one $50 invoice for 2 guests; the reservation ended under a running session and nothing happened on screen; a guest added after the end was billed; the next reservation's heads-up and lock arrived and its holder took the bay over. The 8-player limit: all 8 GSPro slots filled against an allowance of 1 → "Add 7 guests for $175 ($25 each)" → one $175 invoice, allowance 8; the watcher read `setup players=8` on Round Settings (both rows) and `round players=8` on the in-round scoreboard, and no modal followed. Running `api-test.js` twice within 10 minutes trips the sign-in throttle (30 sign-ins per bay per 10 minutes) and the run fails with `THROTTLED`; wait and run it again.

**Released 11 Dec 2026, 04:00** (`473867d` on `main`, tag `kiosk-v1.5.0`). The production deploy went through (the migration runs in the build; `/api/bay-app/session` answers). The test PC's installed kiosk (Clarksville bay 8) updated itself from 1.4.7 at its next start (1% differential download, about 20 s), came up connected with the app banner and "v1.5.0", and with the switches off Play opened GSPro with the new strip and Sign Out closed it and returned to the home screen. It was then closed again, as it had been. Bays get 1.5.0 at their next kiosk start, or from the 6-hourly check once the bay is free. **The switches are still off at both locations**; sign-in, locks and guest prompts on the packaged build have therefore only been seen from source.

**Not verified:** a real bay or a touch screen; the sign-in / lock / players modals on the packaged build (`focus-window.ps1` ships through `extraResources` like the other scripts); a real card charge for the $25 guest (the invoice row was checked, Stripe was not involved); a day-pass holder signing in; Matt Snyder's real plan (tick "No guest limit at the bay" on it if its name does not contain "PGA"); two physical kiosks for the one-kiosk rule (the second was simulated through the API).

**Before switching on — read these**

1. ~~Order: deploy the server, release the kiosk, wait until every bay has updated, then turn the switches on.~~ Superseded: the switches are on and only apply to kiosks on 1.5.1 or later, see the next section.
2. The test PC's installed kiosk is registered as the real **Clarksville bay 8**. With auto-cancel on, a real bay 8 reservation that nobody unlocks on that PC is cancelled after 10 minutes. The owner was told and answered "No action needed for bay 8" (11 Dec), so nothing was changed there.
3. By the owner's choice nothing happens when a reservation's time runs out: the group plays on until the next reservation's lock. Once their reservation has ended the bay shows as free in the booking app, so someone can book it for "now" and the lock then appears with little or no 5-minute warning. The heads-up also waits for the next status poll, so it showed about 10 seconds after the 5-minute mark.
4. The phone number is the only credential, and it can put $25 charges on a member's account.
5. One kiosk per member also stops a member unlocking a second bay they reserved (for friends).
6. With auto-cancel off, a no-show reservation keeps the bay refusing other members until it ends.
7. GSPro crashing or being closed from inside the game ends the member's running reservation; they sign in again and pick a new duration.

### The switches come on with kiosk 1.5.1 (11 Dec 2026)

The owner's instruction: "make the login, lock and guest switches automatically enabled as 1.5.1; if we have any issues, we will roll back all machines to 1.5.0." Point 1 above (wait for every bay, then flip the switches by hand) no longer applies.

- **The switches are on in the database at both locations** (migration `20261211100000_kiosk_switches_on`: enable, sign in at Play, player-count check, auto-cancel; sign-in window 10 minutes, heads-up 5).
- **The server applies them only to a bay whose kiosk reports 1.5.1 or later** (`lib/kiosk-switches.ts`, used by the status route, `bay-session.service`, `bay-players.service`, the players route, cancel-timeout and `bay-walkin.service`). The version is the `v=` the kiosk sends on its status poll, stored on its registration for the other routes. A bay on 1.5.0 or 1.4.x is treated as if every switch were off, so it works as before until it updates, and a bay put back on 1.5.0 has it all off. The old walk-in question (kiosks 1.4.4 to 1.4.7) can no longer be switched on: those kiosks always get "launch".
- The gate was deployed first (`c608aba`), the migration in a second push, so no older kiosk ever saw a switch on.
- Kiosk 1.5.1 is 1.5.0 plus one rule in `poller.ts` (`lockOffered`): a reservation is cancelled as a no-show only if this kiosk actually showed its lock. Without it, a bay that updated part-way through a reservation (its holder playing since before the update, never asked to sign in) would have cancelled that reservation the moment it came up on 1.5.1. Such a reservation is now left alone and its holder signs in to it at Play. Tested from source both ways: started 12 minutes into a reservation → `unlock window passed … (the lock was never shown for it, so it is left alone)`, not cancelled, holder signed in to it; lock shown and ignored → `cancel-timeout … "cancelled":true`.
- `api-test.js` is now 83 checks (the added ones: a 1.5.0 and a 1.4.7 kiosk with the switches on get nothing; the same bay reporting 1.5.1 gets everything).

**1.5.1 was pulled 6.5 minutes after release — Smart App Control blocked its installer (11 Dec, 04:33–04:39)**

- `kiosk-v1.5.1` was published at 04:33 and was the latest release until 04:39. It is now marked **pre-release** on GitHub, and `kiosk-v1.5.0` is the latest release again, so no kiosk is offered 1.5.1 any more. (Done through the GitHub API with the credential git already uses on the test PC: `PATCH /releases/{id}` with `prerelease: true`, then `make_latest: "true"` on 1.5.0.)
- What happened on the test PC (Smart App Control **enforced**, `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy\VerifiedAndReputablePolicyState = 1`): the kiosk downloaded 1.5.1, tried to run the installer, and Windows refused it. `main.log`: `Cannot run installer: error code: UNKNOWN, error message: "spawn UNKNOWN"`, then electron-updater's `elevate.exe` fallback, then `Update installer has already been triggered. Quitting application.` Event log `Microsoft-Windows-CodeIntegrity/Operational`, events 3077 and 3118 ("Smart App Control Block Details") for `Tee24-Bay-Kiosk-Setup-1.5.1.exe`. **The kiosk quit and nothing started it again**, and a second start did exactly the same. With 1.5.0 as latest again the kiosk starts normally.
- The installers are unsigned. Smart App Control lets an unsigned program run only when Microsoft's cloud predicts it is safe, per file. On this PC its log (which starts on 7 Dec) shows no block of any earlier kiosk installer, 1.4.7 and 1.5.0 among them, and a block of 1.5.1; nothing in the build explains the difference.
- **Not known: whether any bay PC has Smart App Control enforced.** A bay that has it and tried 1.5.1 in those minutes has no kiosk on screen until the kiosk is started again (PC restart or sign-in); it then comes up on the version it had. A bay without it that updated in those minutes is on 1.5.1 with sign-in, locks and the guest check on. Admin → location → Settings → Bay app → Bay computers lists each bay's version and when it was last seen.
- The switches are still on in the database and still apply only to 1.5.1 or later, so every bay on 1.5.0 or older has them off.
- What came of it: (a) the updater quit even when the installer could not be started, so one blocked installer took a bay down and kept doing so at every start; fixed in 1.5.4 and later, see "Kiosk 1.5.3, 1.5.4, 1.5.5" below. (b) The installers need a code-signing certificate for Smart App Control to trust them reliably; not done. (c) A build is tried on the test PC before it becomes the latest; see the next section.

**Kiosk 1.5.2 is the latest release (11 Dec, 09:59) — and how a kiosk build is released from now on**

- 1.5.2 is 1.5.1's kiosk code with a new version number (`git diff kiosk-v1.5.1 kiosk-v1.5.2 -- bay-app` is the version in `package.json` and `package-lock.json`). The server's rule is unchanged: the switches apply to 1.5.1 or later, so they come on at each bay as it updates.
- **The release workflow now publishes a pre-release** (`gh release create … --prerelease`). Kiosks read the repo's *latest* release and the website's download page skips pre-releases (`lib/kiosk/release.ts`), so a new build reaches nobody until it is promoted.
- **Releasing a kiosk build:**
  1. `git tag kiosk-vX.Y.Z && git push origin kiosk-vX.Y.Z`; wait for the release to appear (about 2 minutes) and confirm `/releases/latest` is still the old one.
  2. On the test PC: `powershell -ExecutionPolicy Bypass -File scripts\kiosk-try-installer.ps1 -Version X.Y.Z -Install`. It downloads the installer and asks Windows to create its process suspended, then ends it: `ALLOWED` or `REFUSED` (error 4551 = Smart App Control). If allowed, `-Install` runs it with the updater's own command line and checks that the installed kiosk comes up: `RUNNING`, or `REFUSED` again if Windows blocks the installed kiosk (it judges that separately; this is what happened to 1.5.3). **Do not promote a build that is refused at either point.** Without `-Install` only the installer is checked and nothing is installed.
  3. Promote: `gh release edit kiosk-vX.Y.Z --prerelease=false --latest`, or the API (`PATCH /releases/{id}` with `{"prerelease":false,"make_latest":"true"}`), or on github.com.
  4. Put the test PC back on the previous version (`-Version <previous> -Install`), start its kiosk straight away and watch `main.log`: it should download, quit, and come back on the new version within a minute. If it does not come back, make the previous release the latest again at once.
- What was done for 1.5.2 on the test PC: `ALLOWED` at 09:57, minutes after the build; installed over 1.5.1 by hand with the updater's own command line (`--updated /S --force-run`) and came up; Play → the sign-in pad over GSPro, on-screen keys work, Cancel closed GSPro; then the PC was put back on 1.5.0, 1.5.2 promoted at 09:59:18, and the 1.5.0 kiosk updated itself to 1.5.2 by 09:59:45 with no Smart App Control event. The kiosk on the test PC is on 1.5.2 and closed.
- **Smart App Control changed its mind about 1.5.1.** The same file (sha256 `821A5760…`) was refused from 04:37 until at least 09:31 and allowed from 09:50 on, in every copy on the disk, with Smart App Control still enforced and nothing else changed. The packaged 1.5.1 then installed and ran here: unknown number refused with the join / day-pass QR codes, Close closed GSPro. So a refusal can be temporary; a build refused in step 2 may pass some hours later, and the check is worth repeating before giving up on a build. Why the verdict changed is not known.
- Still true: the installers are unsigned, so every new build depends on that verdict. In 1.5.2 and older the updater also quits when its installer cannot start; that is fixed from 1.5.4 on (next section), which no bay has yet.

**Kiosk 1.5.3, 1.5.4, 1.5.5 (11 Dec, 10:27–10:45): a kiosk that survives a refused update — built, none of them promoted. 1.5.2 is still the latest release.**

- **The updater starts the installer itself** (`bay-app/src/main/updater.ts`, `install()` / `startInstaller()`): same command line as electron-updater (`--updated /S --force-run`), and the kiosk quits only once Windows has started the process. When Windows refuses (`spawn UNKNOWN`), the kiosk stays up on the version it has, writes `update-refused.json` in its data folder (`%APPDATA%\tee24-bay-kiosk`), goes on to the home screen, and asks Windows again no more than once an hour (at a start, at the hourly re-check, when the bay goes idle; "Check for updates now" in Settings asks at once). A refused download is re-checked against the releases first, so a newer release replaces it. `autoInstallOnAppQuit` is now off: electron-updater used to run a downloaded installer whenever the kiosk quit, without starting the kiosk again.
- **The kiosk reports it.** The status poll carries `ub=<version>` (empty for none; kiosks before 1.5.3 do not send it). The server keeps it on the registration (`BayAppRegistration.updateBlockedVersion` / `updateBlockedAt`, migration `20261211120000_kiosk_update_blocked`, written by `lib/kiosk-heartbeat.ts`), and Admin → location → Settings → Bay app → Bay computers shows "Update to vX blocked by Windows" on that bay (also on the Troubleshoot page). This is deployed. It is also how it will become known which bay PCs have Smart App Control on.
- **1.5.3 must never be promoted** (its release is titled "do not promote"). Windows allowed its installer and then blocked the kiosk it installed: `Tee24 Bay Kiosk.exe`, event 3077, the dialog "Smart App Control blocked an app that may be unsafe … Microsoft will review the app". The old kiosk was already replaced, so the test PC had no kiosk until the 1.5.2 installer was run again. Cause: electron-builder writes a hash of `app.asar` into the app's .exe ("updating asar integrity executable resource"), so every release shipped an .exe that had never existed before, and Windows judges each one on its own (1.5.0's and 1.5.2's were allowed, 1.5.3's and two local builds' were refused).
- **From 1.5.4 the kiosk .exe is the same file in every release**: `bay-app/build/after-pack.js` (electron-builder `afterPack`) puts the unmodified `electron.exe` back after packaging. Checked on the 1.5.5 build: its `Tee24 Bay Kiosk.exe` is sha256 `1925F358E7F0E967…`, identical to `node_modules/electron/dist/electron.exe` (Electron 33.4.11), and Windows allows it here. Only `app.asar` changes between releases now. **Upgrading Electron changes that file again** and needs the full check on the test PC. (The integrity hash is only read when the asar-integrity fuse is on; it is not.)
- **Windows refuses the 1.5.4 and the 1.5.5 installer on the test PC** (10:40 and 10:44, still at 10:48). They are the same code (1.5.5 is a rebuild under a new number, as 1.5.2 was of 1.5.1). Both stay pre-releases. The 1.5.1 installer was refused for five hours and then allowed, so the next step is to repeat `scripts\kiosk-try-installer.ps1 -Version 1.5.5 -Install` (or 1.5.4) later and promote whichever passes, following the steps above. Until then nothing changes at any bay.
- Tested on the test PC, with the 1.5.5 build unpacked from its installer (7za, nothing run from the installer) and pointed at a stand-in update feed on this PC, against the local server:
  - an update whose installer Windows refuses → `Windows would not start the 9.9.9 installer (spawn UNKNOWN). Staying on 1.5.5; asking again in an hour.`, home screen up, `update-refused.json` written, the server recorded the blocked version on the bay. (On a local package with the same updater code, before the 1.5.5 build existed: restarted within the hour → `refused its installer less than an hour ago; not asking again yet`; record made an hour old → asked again. The hourly re-check while running, and the admin badge on screen, were not watched.)
  - an update whose installer Windows allows (the real 1.5.2 installer) → `installer for 9.9.8 is running; quitting so it can replace the kiosk`, and the installed kiosk was up 23 seconds after the test began; the refusal record was cleared.
- **Not tested: 1.5.4 / 1.5.5 installed by its own installer**, because Windows will not run it here yet. `-Install` does that as soon as it is allowed.
- The protection only exists on a bay once it runs 1.5.4 or later. Getting there is one more update through the old updater, which is why that update must pass on the test PC first.
- What is left for Windows to judge per release: the installer (survivable from 1.5.4 on) and the uninstaller it writes. Lasting fixes: code signing (below), or updating by replacing `app.asar` alone, which needs no installer; neither is built.
- **Code signing (the lasting fix for the verdicts):** the cheapest route that also works from GitHub Actions is Microsoft's Azure Artifact Signing (the former Trusted Signing), Public Trust profile, about $10 a month; Microsoft lists it as supporting Smart App Control. It needs an Azure subscription in the business's name and Microsoft's identity validation of the business (a few business days, done in the Azure portal by the owner). electron-builder signs with it through `win.sign` with `type: "azure"` (`endpoint`, `codeSigningAccountName`, `certificateProfileName`, `publisherName`) and the secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` in the workflow. A signed kiosk also checks that each update is signed by the same publisher (electron-updater, `publisherName`), so the first signed release should be tried on the test PC as an update *from an unsigned build* as well as a fresh install, and the publisher name must not change afterwards. Not set up; nobody has an account yet.

**Turning it off again**

- Fastest, no bay touched: Admin → location → Settings → Bay app → Kiosk behavior, switch off what is causing trouble (or all four). Kiosks pick it up on their next status poll.
- Everything at once, from the server: set the Vercel env var `KIOSK_SWITCHES_MIN_VERSION` to a version no kiosk has (e.g. `9.9.9`) and redeploy. Every kiosk then behaves like 1.5.0.
- **Kiosks never install an older version by themselves** (electron-updater: "downgrade is disallowed"). Deleting the 1.5.1 release does not move a 1.5.1 bay back. Putting 1.5.0 back on a bay means running the 1.5.0 installer on it, or releasing 1.5.0's code under a higher number. The two options above have the same effect without that.

### Booking rules at the kiosk: one bay, one reservation, one check-in a day (server only, 11 Dec 2026 — no kiosk release)

Asked for by the owner alongside the same rules on the website and in the member app. Everything is in `services/bay-session.service.ts`; the kiosk needs no change because it already shows the server's message for any refusal code it does not know. Like the rest of sign-in, it only applies to kiosks on 1.5.1 or later.

- **One kiosk at a time, for everyone but staff.** `findElsewhere` now looks at every open session on every other kiosk instead of only this member's: a person is in use where they are signed in, where they were added as a member, and (new) where the reservation being played carries their phone number. That last one covers a reservation holder who is not a member, who was not checked before, and a member whose reservation is linked to a different record of theirs. The PGA plan was always held to it; **staff phone numbers still are not** (staff unlock bays for other people; `does not hold admins to it` in the tests).
- **Two kiosks in the same second.** The check ran only before the sign-in, so the same number typed on two kiosks at once passed on both. `startSession` looks again after the session exists; whichever sign-in finds the other backs out (session ended as `CANCELLED`, a reservation it had just made is cancelled) and answers `ALREADY_SIGNED_IN`. Both can lose, both can never win.
- **One reservation at a time.** Play on a free bay makes a reservation from now, so it is refused with the new code `OWN_RESERVATION` while the member has a reservation running on another bay ("You have Bay 12 reserved until 2:50 PM. You can only play one bay at a time."), and the durations offered stop at their next reservation on any bay ("Your reservation on Bay 12 starts at 2:00 PM…" when that leaves nothing). Their reservations are found by member record or phone number, at either club. The "three reservations at a time" limit is not applied at the kiosk: someone standing at a free bay is not holding a future slot.
- **A sign-in is a check-in.** `recordBayAppVisit` used to write one `BAY_APP` visit per reservation, in addition to the visit from the door. A member now has one visit per club per calendar day (`lib/check-in-day.ts`, `services/check-in.service.ts`; the door code in `attendance.service.ts` and `mobile-door.service.ts` uses the same lookup): a sign-in after opening the door is added to the door's visit (it gains the bay and the reservation), and a sign-in with no door open that day is the visit. Every member sign-in counts, including a member who signs in after the holder and a member added with "Add another member". A holder who is not a member still gets one visit per reservation. The admin check-in pages now count `KISI`, `MOBILE_APP` and `BAY_APP` visits (they counted `KISI` only).

Tested with 17 new cases in `bay-session.service.test.ts` (60 in the file) and read-only against production data; **not run on a kiosk**. At the time, 20 of 24 bays were still on 1.5.0 or older, so sign-in was not in use on them and `BaySession` was empty.

### Player count, screenshot with every alert, new wording (kiosk 1.5.6, 14 Dec 2026 — built as a pre-release, **not run on Windows, not on any bay**)

Asked for by the owner: the too-many-players modal was coming up more and more when it should not.

**What production showed (read-only, 11–14 Dec, every kiosk on 1.5.2):** 38 alerts, all mid-round, all answered "Additional players are authorized", none reviewed. **25 of the 38 came from two bays, Louisville 9 (15 alerts, on 11 of about 20 member sessions) and Louisville 10 (10 alerts, on 8 of 11)**; every other bay had 0 to 3. Several reservations were asked twice within minutes with a growing count (3 then 4, 4 then 6, 5 then 6), which GSPro cannot do mid-round. Two or three alerts came 2 to 9 minutes after a sign-in that replaced the previous session, with the previous group's round still on the screen. So most of these are the kiosk misreading the screen, not members bringing people. **What those two bays show that the others do not is not known**: there is no screenshot or OCR dump from them (that is what the screenshot below is for).

**What 1.5.2 does that allows it** (`screen.ts` up to 1.5.5): every line of text that reads `<number> yds` anywhere in the left 45% and top 55% of the screen is a player; two such lines make the screen a round even without the hole card; two scans in a row that agree are believed; the Round Settings screen is checked too; and a member who signs in while the last group's round is still up is held to that round.

**1.5.6** (`bay-app/src/main/player-count.ts`, pure, tested in `lib/kiosk-player-count.test.ts`; `screen.ts`; `players.ts`):

- **Only the player list in the top-left corner counts.** A player is a `<number> yds` line in that corner whose left edge is within 15% of the screen width of the leftmost one (one column), one per screen line. Text further right (the shot's distance, a distance in the middle of the screen) is not a player.
- **Only a round, and only with the hole card.** The count is taken only when `PAR 3..6` is readable top-right. Two `yds` lines without it still make the screen a `round` (Export and the scan pace depend on that) but give no count. **The Round Settings screen is no longer checked**: the modal's "Go back and remove a player" button is gone with it.
- **The count has to settle.** A round's count is decided once, after at least 8 readings over at least 45 seconds, as the lowest count left after setting aside the lowest fifth of the readings (a reading that misses a row is common; one that invents a row is what caused this). Afterwards it can only go down. Scans stay at 2.5 s until it settles (at most 3 minutes), then relax to 30 s as before. So the modal comes up about a minute into a round at the earliest, not at the first tee shot.
- **A round belongs to the reservation it began under** (`RoundOwner`). A round already on the screen when a member signs in is never held against them; the next round they start is.
- **The screenshot.** Before the modal goes up (it would cover GSPro), the kiosk takes the screen once more with `screen-ocr.ps1 capture`, up to three times until the picture shows at least the count, shrinks it to a 1280 px JPEG (about 200 KB) and keeps it with the rows it counted. Pressing the button sends it with the alert (`evidence` on `POST /api/bay-app/guest-violation`; sent again without the picture if the upload fails). If no picture could be taken the alert still goes, saying why.
- **Wording**: the button reads "This is a mistake, all players are authorized"; the line under it "Mistakes happen. If you received this message by mistake, please request a manual review and continue playing."

**Server (live from this deploy, works with every kiosk version):** `GuestViolation.evidence` (what the kiosk read) and `GuestViolationImage` (the picture, in the database; migration `20261214170000_guest_violation_screenshot`), checked by `lib/guest-violation-evidence.ts` (JPEG or PNG by its first bytes, 1.5 MB at most). Admin: **Organization → Unauthorized Players** (`/admin/unauthorized-players`) lists every location's alerts, the notification links there, and the location's Troubleshoot → Bay Alerts shows the same list for one location. An opened alert shows the screenshot with the counted rows outlined; alerts from kiosks before 1.5.6 say "No screenshot". The picture is served by `GET /api/admin/bay-alerts/[id]/image` to admins of that location only.

The owner chose to leave the check on at every bay in the meantime, so the false modals continue until 1.5.6 is promoted. First step: `scripts\kiosk-try-installer.ps1 -Version 1.5.6 -Install` on the test PC.

**Not tested, and what to check on the test PC before promoting 1.5.6** (in addition to the installer check under "Kiosk 1.5.2 is the latest release"; 1.5.6 also carries the 1.5.3–1.5.5 updater changes, which no bay has):

1. **The rules were written without a real in-round screenshot** (none was available from this Mac). Start a round with 2, 3 and 4 players and watch `[screen]` / `[players]` in the kiosk log: the count must settle on the real number within about a minute. If GSPro's player list is not a column of `yds` lines in the top-left corner on a bay, the count stays empty and the modal never comes up; that is the safe direction, but it would mean the check is off there.
2. With an allowance of 1 (a plan with no guests), a 2-player round must raise the modal once, about a minute in; pressing the button must put an alert with a screenshot under Unauthorized Players, with each player's row outlined.
3. Sign in on a bay where a 4-player round is already up: no modal. Start a new round with too many players: modal.
4. The picture: `nativeImage` resizing was only checked on a Mac with the same Electron version; on Windows check the alert has a readable picture and that taking it does not flash or stall GSPro.
5. Louisville bays 9 and 10 are where it went wrong; their first alerts after the update are the ones to look at.

### No-show text, extend at 5 minutes, bay questions, softer players wording (kiosk 1.5.7, 15 Dec 2026 — tagged `kiosk-v1.5.7` for a pre-release build; **not run on Windows, not on any bay, not to be promoted until it passes on the test PC**)

Asked for by the owner. 1.5.7 is 1.5.6 plus the three kiosk items below, so everything under "what to check before promoting 1.5.6" applies to it too.

**1. No check-in within the unlock window → cancelled and texted (server only; live from the deploy, works with the 1.5.2 kiosks on the bays).** The cancel was already in place: both locations have `bayAppAutoCancelOnTimeout` on with `bayAppUnlockMinutes` 10, and the kiosk's lock screen calls `POST /api/bay-app/cancel-timeout` (about 37 such cancels in the week before). What was missing was the text. The route now sends `NO_SHOW_CANCELLATION_TEXT` (`lib/booking-cancellation.ts`) through `sendNoShowCancellationText` in `booking.service.ts`: "Your Tee24 Golf reservation for {date} at {time} was cancelled because no one checked in within {N} minutes of the start time." It goes through the same push-or-text router as the other booking messages, is logged under source `booking.cancelled`, and is sent whether or not the location's Cancellation Confirmation message is switched on. **Limit, unchanged:** the cancel is made by the bay's kiosk, so a reservation on a bay whose kiosk is off or not showing the lock is not cancelled and not texted.

**2. "You have 5 minutes left, would you like to extend?" (needs 1.5.7).**

- Server: `lib/bay-extension.ts` (pure, tested), `extensionOfferFor` / `extendReservation` in `bay-session.service.ts`. `GET /api/bay-app/status` gains `extension: { bookingId, end, promptAt, options, next } | null`; `POST /api/bay-app/session` gains `{ action: "extend", minutes }`.
- The offer exists only for the signed-in session's own reservation (online or walk-in), from 7 minutes before its end until its end, and only when at least 15 minutes are free after it. Options are 15-minute steps up to 3 hours or up to the next reservation on the bay, whichever comes first; when the gap is not a multiple of 15 the exact gap is the last option (50 minutes free → 15, 30, 45, 50). The holder's own next reservation on another bay also caps it.
- **`maxBookingMinutes` is deliberately not applied** (the owner asked for the extension to override the 3-hour limit and any other limit on reservation length). Nothing is charged for the added time; the booking's `end` moves, with an audit entry `booking.extend`.
- Two kiosks cannot both win: the update is conditional on the old end time, and a conflict found afterwards is rolled back. An answer up to 60 seconds after the end is still taken.
- Kiosk: overlay mode `extend` (`ExtendFlow.tsx`), shown at 5 minutes left while GSPro is running, below the sign-in and next-reservation screens. "No thanks" hides it for that end time and changes nothing else: they play on until the next reservation's heads-up, as before. It does not take the keyboard and does not count as activity for the idle timer.

**3. Three questions after "Start playing" (needs 1.5.7).**

- Is the bay clean? (general trash, cans, nicotine pouches, broken tees, dirt, other) · Was anything left behind? (clubs, clothing, headphones, electronics, other with a text box) · Does everything appear to be in working order? (projector, simulator, computer monitor, hitting mat, screen). A good answer moves on at once, so a bay in good order is three taps.
- Asked once per reservation, of the person who holds or made it (not staff, not a member added to the bay). The server decides: the sign-in response's `bayCheck: true`. The kiosk closes the form as soon as "Done" is pressed and sends in the background (`POST /api/bay-app/session` `{ action: "bay-check", answers }`, retried while the server is unreachable); the form goes away by itself after 4 minutes untouched, with nothing sent.
- Server: `BayCheckReport` (migration `20261215060000_bay_check_reports`), `lib/bay-check.ts` (pure, tested), `services/bay-check.service.ts`.
- **The group before** is the most recent checked-in reservation on that bay that began before this one and ended within the last 24 hours, and is not the same person. No such group → no text, staff are still notified.
- **Dirty** → text to the previous holder: "Hi {first name}, Rob from Tee24 here. The group that came to bay {N} after you reported it was dirty. In the future, can you help us keep Tee24 clean by picking up any {items}? Thanks." Items are only trash, cans, nicotine pouches and broken tees; dirt or "other" alone sends no text.
- **Left behind** → text to the previous holder naming the ticked items and asking them to reply. What was typed under "other" goes to staff only, never into the text.
- Both are sent as a text message (not a push), logged under sources `bay.check-dirty` / `bay.check-left-behind`. One of each per previous reservation, however many later groups report it. Reported between 9 PM and 9 AM club time, the text waits until 9 AM unless the previous group left within the hour; held texts go out from the `automation-tick` cron (`sendDueBayCheckTexts`) and are dropped after 36 hours.
- **Every "problem" answer raises an admin notification** (`bay.check-dirty`, `bay.check-left-behind`, `bay.check-not-working`), saying who reported it, what, who was on the bay before and whether they were texted.
- **Admin → Notifications → Surveys (15 Dec, server only)** lists every survey from the locations the admin can manage. One with a problem answer is flagged Cleaning, Left behind or Damage (`surveyFlags` in `lib/bay-check.ts`) and stays under "Needs action", counted next to Surveys in the menu, until someone presses Mark handled (`handledAt` / `handledById` / `handledNote`, migration `20261216010000_bay_check_handled`; it can be reopened). Each row shows who reported it, what was ticked, the group before and what became of their text: sent, waiting for 9 AM, or refused by the phone company (read from the message log by the text's own words). The page is open to every admin, for their own locations. It sat under Overview for one evening; `/admin?view=survey` redirects to it. The staff notifications above carry a link to the survey (`adminRoutes.survey(id)`) but are no longer listed in the general inbox: see the menu note below. `listBaySurveys` / `baySurveyStats` / `setBaySurveyHandled` in `bay-check.service.ts`, `GET`/`POST /api/admin/bay-surveys`.
- **The Notifications menu (15 Dec, server only).** Notifications in the admin menu opens four pages, each with a red count of what is waiting: General (unread notifications), Surveys (flagged, not handled), Cancellation Requests (open) and Unauthorized Players (not reviewed). Closed, the row shows the total. The counts come from `services/admin-alerts.service.ts`, are sent with the page by `app/admin/layout.tsx` and refreshed by the menu every minute, when the tab is looked at again and on each page change (`GET /api/admin/notifications/alerts`). The kinds with a page of their own (`OWN_PAGE_KINDS` in `services/staff.service.ts`: the three `bay.check-*`, `bay.guest-violation`, `membership.cancel_requested`) are left out of the general inbox, so one event raises one alert. General has a Clear alerts button that marks every general notification read; read state is shared by all admins, as before. Unauthorized Players has Mark all reviewed (asks once, then `POST /api/admin/bay-alerts { action: 'review-all' }`): it marks what is still waiting, in the one location on a location's page or in all the admin's locations on the organization page, and leaves earlier reviews and their notes alone.

**4. Too-many-players wording (needs 1.5.7).** "Quick player check" / "Is everyone on this bay signed in?", with "This is a new system we are trying out, and there may be mistakes." The second button reads **System Mistake** with "All players are authorized" under it; under both buttons: "Clicking System Mistake will trigger a manual review by the Tee24 team using camera footage. Unauthorized guests will be charged $50 to the account." (the amount is the location's fee from the alert). What the button does is unchanged.

**Tested:** unit tests (`lib/bay-extension.test.ts`, `lib/bay-check.test.ts`, `lib/booking-cancellation.test.ts`, `services/bay-session.service.test.ts`), the routes against a scratch database, and the three kiosk screens in a browser with a stand-in for the kiosk bridge. **Not tested:** anything in Electron or on Windows. On the test PC before promoting: the extend prompt appears over GSPro at 5 minutes left and a tap on it works while GSPro has the keyboard; after adding time the next-reservation heads-up follows the new end; the questions appear after "Start playing" and Play still starts GSPro behind them; the text box under "Other" takes typing from the bay keyboard.

### New Update Available, Out of Order and Enable This Bay (kiosk 1.5.8, 15 Dec 2026 — **promoted to the bays the same evening on the owner's instruction, without a test-PC run**)

Asked for by the owner. 1.5.8 is 1.5.7 plus the two items below, so everything to check before promoting 1.5.6 and 1.5.7 applies to it too.

**1. "New Update Available", bottom right of the home screen.**

- Before: a kiosk learned of a new release only when it started or at the six-hourly check, and then installed it by itself. Updating sooner meant an admin signing in and using Settings → App & updates → Check for updates now.
- Now the kiosk also reads the latest release's `latest.yml` (`https://github.com/robtee24/tee24-booking/releases/latest/download/latest.yml`, the file electron-updater itself reads) one minute after start and every 10 minutes: `peek()` in `updater.ts`, version comparison in `update-check.ts` (pure, tested from `lib/kiosk-update-check.test.ts`). Nothing is downloaded by a peek, and a failed peek changes nothing.
- `availableUpdate()` is non-null when the latest release is later than the running version, or an update is downloaded and waiting (held because someone was playing, or refused by Windows). The poller puts it in the kiosk state as `update: { version, refused } | null`; the home screen's footer shows the button next to the version number.
- Pressing it asks once ("Update this kiosk now?" · Not now / Update now), then runs `kiosk:updateNow`, which is `checkForUpdatesNow` without the admin sign-in: download, install, restart, with the usual splash. It is refused while GSPro is running (the home screen is not on screen then anyway). Outcomes shown above the button: already up to date, could not download, or Windows would not start the installer (the button stays, and the confirmation says the last try was refused).
- **Anyone at the bay can press it.** It can only install what is already the latest release, the same thing the kiosk would install by itself.
- **The automatic checks are unchanged**: start-up, every 6 hours, and at idle close. The button is for the hours in between.
- **It cannot be seen on the test PC before promotion.** The test PC runs pre-releases, which are ahead of the latest release, so nothing later is on offer and there is no button. The first time it can appear is on a kiosk running 1.5.8 once a later release is promoted. What it runs when pressed is the Settings check that has been on the bays since 1.5.3; what is new and unseen on Windows is the peek and the button itself.

**2. A disabled bay says "Out of Order".**

- A bay is disabled in the admin console (Scheduling → Bays). `GET /api/bay-app/status` already sent `bay.disabled`, and the kiosk already left a disabled bay without locks or sign-in, but the home screen still offered Play.
- Now the centre of the home screen is replaced by **Out of Order** / "The Tee24 Team is working hard to get this bay back online as soon as possible." No Play, no Setup Help tile, no today's schedule. The top bar is unchanged: Schedule, Help and the Settings gear (admin sign-in) all work as before. `kiosk:play` also refuses on a disabled bay.
- **Enable This Bay** at the bottom opens a keypad asking for the phone number on a Tee24 admin account (the same sign-in as Settings: `POST /api/bay-app/auth`). It is asked every time, even if an admin is signed in to Settings, and the sign-in is used for this one action and not kept. On success the kiosk calls `PATCH /api/bay-app/bay-settings { deviceId, disabled: false }` and the normal home screen is back at once (`poller.bayEnabled()`), without waiting for the next poll.
- Server: the PATCH accepts `disabled: false` only; `disabled: true` (or anything else) is a 400, so a bay can be taken out of service only from the admin console. The admin must have access to the location (403 otherwise; the kiosk says "Your admin account does not cover this location."). Enabling writes an audit entry: action `settings.update`, entity `Bay`, before/after `disabled`, metadata `via: "KIOSK"` with the bay and device.
- The kiosk learns that a bay was disabled or enabled from the console on its next poll (15 seconds on an idle bay) and switches screens then.
- A bay disabled while someone is playing is not interrupted: the home screen is behind GSPro, and Out of Order is what they return to. Reservations on a disabled bay are the admin console's business, as before.
- **Needs 1.5.8.** The 1.5.2 kiosks on the bays keep showing the normal home screen on a disabled bay.

**Tested:** `lib/kiosk-update-check.test.ts`; the PATCH against a scratch database (enables and logs who, refuses without sign-in, refuses an admin of another location, refuses `disabled: true`, other bay details still save); both screens and both dialogs in a browser at 1920×1080 with a stand-in for the kiosk bridge (each update outcome; wrong number, wrong location, right number). **Not tested:** anything in Electron or on Windows. In particular nobody has seen the peek reach GitHub from a bay PC, or the button's install run. On the test PC before promoting: disable the test bay in the console and watch the screen change within a poll; Enable This Bay with an admin number brings Play back and the console shows the bay enabled; a non-admin number is refused; Settings still asks for a sign-in afterwards.

### League: play for money or for free, 17 courses, tees, misread-only mulligans (server 15 Dec 2026; kiosk 1.5.9 — **promoted to the bays on 16 Dec 2026 at 2:06 PM ET on the owner's instruction, without a test-PC run**)

**Release, 16 Dec.** The owner asked whether the bays showed the free option; they did not (22 kiosks on 1.5.8, the test PC on 1.5.2 and offline for five days). Offered the test PC first, he chose to release to every bay at once. `gh release edit kiosk-v1.5.9 --prerelease=false --latest` at 14:06 ET. `git diff kiosk-v1.5.8 kiosk-v1.5.9 -- bay-app` is the league screens, their API calls and the version number, nothing else. First bay to take it: Louisville bay 5, which had been offline, came up on 1.5.9 by 14:14 with no blocked-update report, so Windows allowed that installer and the kiosk it installed on that PC. The other bays take it at their next check (start-up, every 6 hours, idle close) or when someone presses New Update Available. Which bays are on it: `BayAppRegistration.appVersion`; a bay Windows refuses shows in `updateBlockedVersion`. To go back: `gh release edit kiosk-v1.5.8 --latest` stops further bays updating, but a bay already on 1.5.9 does not go down a version by itself. **Still not done by anyone: a league score submitted from a bay** (the money/free buttons, the scorecard read, a real charge).

- **Schedule.** Migration `20261215230000_league_free_play_courses` restarts `league_season_2026` at week 1 = Mon 14 Dec 2026 and sets 17 weeks (week 17 closes Sun 11 Apr 2027), each with course, who built it (`LeagueWeek.courseDesigner`), tee (`teeName`, `teeYards`). It does nothing if the league has any score, entry or payout. Championship moved to Sat 17 Apr 2027 noon; `teeRules` (tees by age) emptied because each week now has one tee; `mulligans = true`. Weeks 9 (The Glades GC), 16 (DPC Pebble) and 17 (Adare Manor) have no tee yet: set it in Admin → League → week.
- **Schedule pushed one week, 16 weeks (19 Dec 2026, owner's request).** Migration `20261219160000_league_push_one_week`: week 1 (A.L. Gustin) stays open and closes Sun 27 Dec instead of Sun 20 Dec; weeks 2–5 each move a week later; the DPC Sodgrass (TPC Sawgrass) week is deleted; the courses after it keep their dates and move up one number (Cabot Cliffs = week 6 … Adare Manor = week 16, still closing Sun 11 Apr 2027). Championship unchanged. So the weeks without a tee are now **8 (The Glades GC), 15 (DPC Pebble) and 16 (Adare Manor)**. Week rows were renumbered, not recreated, so the ids no longer match the numbers (`league_season_2026_w7` is week 6); nothing reads the id that way. The migration does nothing if week 1 has closed, the Sodgrass week has any score or entry, or the schedule was already changed. The league had no scores at the time. Players had been texted "submit by Sun Dec 20" on 15 Dec; no correction was sent by the migration (`openNotifiedAt` on week 1 is kept, so the cron does not text again).
- **One league for both locations: the Louisville bays now get it (server only, 21 Dec 2026, owner's request).** Until now the 14 Louisville kiosks showed "No league is running right now": `GET /api/bay-app/league` returned no leagues for them, and lookup / join / check / submit were refused. Cause: the league is shared "by organization", but in production neither location nor the league has an `organizationId` (there is one `Organization` row, nothing linked to it), so only the home location (Clarksville) matched. The rule now lives in `lib/league/scope.ts` (`leagueScopeWhere`, `leagueVisibleAt`, tests beside it): a league without an organization is shared by every location without one. No data was changed and no kiosk release is needed. Side effects of the same rule: an admin limited to Louisville now sees the league in Admin → League, and "a league is already running" is now also enforced when creating one from Louisville. **Buy-ins are invoiced at the league's home location (Clarksville, no tax) whichever bay the score comes from**; the card is still charged through the Square account that holds it (`cardChargeRoute`). Tested on the scratch database with a Louisville kiosk and a Louisville member: feed, lookup, join, pre-check, and a money submission ($10, invoice at Clarksville, pot updated) with Square stubbed; then the live feed read for one bay at each location. **Still not done: a real score from a real bay at either location.**
- **Money or free.** `LeagueEntry.status` gains `FREE`. The kiosk sends `entries[].play: "MONEY" | "FREE"`; `chargeEntry` charges nothing and creates no invoice for FREE. A player with no card can only play free; asking for money without a card is `PAYMENT_REQUIRED` and nothing is saved. One score per week still holds, so the choice cannot be changed by submitting again (staff can: Admin → League → Scores).
- **Who wins money.** `computeWeek` ranks the money places among players whose entry is `PAID` or `WAIVED` (staff comp) only: `moneyPlaces` / `teamMoneyPlaces` in `lib/league/payouts.ts`. Leaderboard ranks, points, handicaps and teams still include everyone. A free player on a winning team gets no share; that share goes to the championship pot. Pot = paid entries only, as before.
- **Play ahead / no late scores.** Unchanged rule (`assertWeekOpen`): any week before its deadline, never after. New: a later week with no tee announced cannot be played ahead (`weekSubmittable`, `courseProblems`); the running week is never blocked for a missing tee.
- **Mulligans.** With `League.mulligans = true` the scorecard's mulligan setting is not checked at all. The rule (misread only) is on the honour system; staff enforce it with Admin → League → Money → **Forfeit winnings** (`forfeitWinnings`): unpaid winnings are cancelled, winnings already marked paid are charged to the card on file as one invoice ("Tee24 Winter League — winnings forfeited"), and the total moves to the championship pot. If the card declines nothing changes for the paid winnings (invoice written off, retry later). Forfeited payouts survive a week recompute.
- **Course matching** (`courseOnCard`): "X (Y)" matches either name ("DPC Sodgrass (TPC Sawgrass)"), apostrophes and one-letter words are ignored ("Hell's Point", "A.L. Gustin"), and a one-letter OCR slip is only forgiven after the first letter (Gustin ≠ Austin; both are on the schedule). Still unverified against a real GSPro scorecard — the league has never had a real submission.
- **Kiosks older than 1.5.9** (the fleet was on 1.5.8 until the 16 Dec release) have no money/free buttons. The server reads the version from `User-Agent: Tee24BayKiosk/x.y.z` (`isLegacyKiosk` in `app/api/bay-app/league/route.ts`) and for them: a submission means money (their confirm screen says $10 is charged), no-card players are still blocked, the tee is folded into the course text ("Oakmont CC (by Adamtc4) · Green tees · 6,947 yds"), and the tutorial says to ask staff for a free entry. Their screens still say "Mulligans must be OFF" (hard-coded), although the server no longer rejects such a card.
- **Kiosk 1.5.9** (`LeagueFlow.tsx`): two buttons under each player ("Play for money · $10 weekly buy-in" / "Play for free · no charge, not eligible for winnings", nothing preselected; money is disabled without a card), a "Play for money or play for free" card with **See how winnings are distributed** (text from the server: `payoutBreakdown`), the tee on the week banner and confirm screen, misread-only mulligan wording, and the confirm button totals only the money players.

**Tested:** unit tests (`lib/league/payouts.test.ts`, `ocr.test.ts`, `course.test.ts`); the migration and a full week (submit money/free/no card/minor/old kiosk, play ahead, closed week, payouts, forfeit with and without a declined card, recompute) against a scratch Postgres with Square stubbed; the 1.5.9 submit flow in a browser with a stand-in for the kiosk bridge. **Not tested:** a real bay, a real GSPro scorecard, a real Square charge.

### League console in the admin, championship pot rule, score corrections (server only, 15 Dec 2026 — no kiosk release)

- **Admin → League opens the running league directly** (`app/admin/league/_console/LeagueConsole.tsx`; `/admin/league/[id]` still works). Tabs: Weeks, Scores (every score of the season: filter, sort, export, correct, reject, enter by hand), Leagues (overall points, straight, handicapped, team, with week-by-week tables), Players (season numbers; a row opens `/admin/league/[id]/player/[playerId]` with every week, every stat, winnings and the edit controls), Money, Settings, Sign-ups. Dates are shown in the league's time zone.
- **Championship pot.** Free players qualify on points like anyone else but are not paid from the pot. `championshipPotEligible` (`lib/league/stats.ts`) = eligible for winnings **and** bought in at least once in a closed week (a paid buy-in, or one staff waived; an under-18 player's weeks are free and never count). `awardChampionship` refuses an award to anyone else (`NOT_POT_ELIGIBLE`); the standings feed carries `buyIns`, `freeRounds`, `championshipPotEligible`; the rule is in `payoutBreakdown` notes (the kiosk shows it as is) and on the rules pages.
- **Money ⇄ free after the score is in** (`setEntryPlay`, admin action `entry-play`): to free refunds a charged buy-in first (nothing changes if the refund fails); to money charges the card on file now (nothing changes if it can't be charged). Under-18 players can't be switched. Needed because bays on a kiosk older than 1.5.9 can only submit for money.
- **Correcting a closed week** (`computeWeek` with `recompute`): no longer redraws the next week's teams when they already exist (it used to, which threw away that week's partners and, once that week was closed, its match results); it now works the later closed weeks out again in order, because a handicap is built from every earlier round; "paid out" ticks are kept when the same player still wins the same amount, and staff are told (toast + admin notification `league.paid-winnings-changed`) when winnings already handed over have changed.
- **Mulligans on the card.** With the league set to allow them (the current setting) a card showing mulligans on is never rejected, on any kiosk version; the check only exists when the league has them off. Fixed in `readSettings`: a card that lists `Gimmes: 10 ft` followed by `Mulligans: Off` was read as gimmes off and rejected.
- Not tested: a real Square refund or charge through `setEntryPlay` (covered with billing mocked on a scratch database), and a real GSPro scorecard.

### Remote-support server (deployed 27 Oct 2026)

- MeshCentral runs on Fly.io: app `tee24-remote`, region `ord`, one machine, volume `meshcentral_data` (config and DB live on the volume, so the Dockerfile’s `config.json` is only used on first boot). Public URL **https://remote.tee24.golf** (Fly cert issued; CNAME at Bluehost → `tee24-remote.fly.dev`). The site is served by Fly, not Vercel — Vercel is serverless and cannot hold the agents’ persistent WebSockets.
- Deploy from `infra/meshcentral/` (not the repo root, or the Dockerfile’s `COPY config.json` fails): `flyctl deploy --ha=false -a tee24-remote`. flyctl lives at `%USERPROFILE%\.fly\bin\flyctl.exe` on the test PC.
- Account: `tee24` (site admin, rob@tee24.golf). Password is in `%USERPROFILE%\tee24-meshcentral-admin.txt` on the test PC — not in the repo. Reset with `node meshcentral --resetaccount tee24 --pass …` over `flyctl ssh console`.
- Device group: **Tee24 Bays**, id `mesh//s1jG4sPkk0eTlp6qRw7alOr3MfE2zB1YrY4ESxNFM1EJRupfL17fjfIQ$DHYmNIN`. Agent download: `https://remote.tee24.golf/meshagents?id=4&meshid=s1jG4sPkk0eTlp6qRw7alOr3MfE2zB1YrY4ESxNFM1EJRupfL17fjfIQ%24DHYmNIN&installflags=0`.
- Vercel env (what makes the kiosk install button and the admin Troubleshoot deep-link work): `MESHCENTRAL_URL=https://remote.tee24.golf`, `MESHCENTRAL_MESH_ID=<the mesh id above>`, `MESHCENTRAL_ADMIN_USER=tee24`, `MESHCENTRAL_LOGIN_TOKEN_KEY=<output of 'node meshcentral --logintokenkey' on the server>`. Redeploy after setting them.
- **Remote in** opens MeshCentral on the device’s Desktop tab signed in as `tee24`, but MeshCentral has no auto-connect URL flag: the canvas is black with a small “Disconnected” label until you click **Connect**. Two URL gotchas fixed on 27 Oct in `deviceSessionUrl`: `gotonode` must be the bare id (no `node//`), and it must not be percent-encoded — MeshCentral reads the query string raw and discards any value containing `%` (node ids contain `$`).
- GSPro (borderless fullscreen) and the kiosk both capture fine over remote desktop; a black screen is not a capture problem.
- Login tokens are only valid if the signer’s clock is within 30 s behind / 60 min ahead of the server. Vercel is fine; the test PC’s clock was 15 h fast on 27 Oct, which is why a locally signed token was rejected.
- Server-side commands go through `flyctl ssh console -a tee24-remote -C "sh -c '…'"`; `meshctrl` is at `/opt/meshcentral/meshcentral/meshctrl.js` and authenticates with `--loginuser tee24 --loginkey <token key>` against `ws://127.0.0.1:8080`.
- Installing the agent needs one UAC approval on the bay PC. `%USERPROFILE%\tee24-remote-setup.ps1` on the test PC does the clock resync and the agent install in one elevated run.

There is no DevTools shortcut in the packaged app.

#### No bay could be remoted into (kiosk 1.4.6, 7 Dec 2026)

Field report: "I can't remote into any bay." Cause: **no bay has ever run the agent.** The MeshCentral device group "Tee24 Bays" held exactly one device — the Clarksville test PC. The server, the login page and the agent download all work; there is simply nothing on any bay to connect to. "Remote in" in the admin Troubleshoot tab stays disabled for a bay until that bay's agent reports a node id.

The agent is not part of the kiosk installer and cannot be installed silently by an update:

- `-fullinstall` registers a **Windows service**, which needs admin (one UAC prompt). The kiosk runs non-elevated (the logon task is RunLevel Limited), so it cannot do this without a person approving the prompt.
- The agent *can* run in **user/console mode** with no prompt (`MeshAgent.exe run`), and it does connect that way — verified 7 Dec by running the upstream `MeshService64.exe` on the test PC with no elevation; it appeared as a second device within seconds. But user mode degrades remote desktop (KVM) and does not survive the two blockers below, so it was not adopted.

Two blockers that also apply to the bays:

- **Windows Defender quarantines it.** Defender classifies the agent as `HackTool:Win32/Meshagent` (a PUA) and deleted it from the test PC within seconds, both the installed copy and the test copy. **Fix (1.4.6):** `remote.ts` now adds a Defender exclusion for `C:\Program Files\Mesh Agent` and the `MeshAgent.exe` process in the *same* elevated step as `-fullinstall` (one encoded elevated PowerShell behind the single UAC prompt). Adding the exclusion needs admin, which the install already has.
- **Smart App Control** (on the test PC) blocks the agent at the Code-Integrity level, below Defender, and cannot be changed from a script. A bay with SAC on will still fail; the Settings screen now tells staff to report which bay is affected. Most dedicated bay PCs should have SAC off.

The "Set up remote access" button (Settings → Remote support) is the guided per-bay flow: press it, approve one Windows prompt, done. The device id is reported to the admin console automatically on the next heartbeat.

**Untested end-to-end:** Smart App Control is on on the test PC, so the elevated install + agent run could not be exercised there. What was verified: the agent connects in user mode, Defender quarantines it, the `-EncodedCommand` elevation mechanism round-trips, and `Add-MpPreference` exists. **Before trusting this on all bays, run "Set up remote access" on one real bay** (owner can reach a bay later) and confirm it shows "Remote ready" under Troubleshoot and that "Remote in" connects.

Helper on the test PC: `C:\Users\info\tools\mesh\mc.js` runs `meshctrl` against the server using the admin login in `%USERPROFILE%\tee24-meshcentral-admin.txt` (password never printed): e.g. `node mc.js listdevices --json`, `node mc.js removedevice --id node//<id>`.

## Still untested on real hardware

- Help (and therefore unlock / warning / export) staying above Golfin’s modal after Golfin is clicked.
- Play launching `IDRAMonitor.exe` from the kiosk (as opposed to from a shell), home hiding, **Ctrl+Shift+T**, home returning when GSPro exits.
- GSPro “Connected”, live ball flight, and a CSV produced by GSPro’s own clipboard → Export CSV (as opposed to the sample file).
- Schedule, 10-minute warning, and phone check-in against a real booking on that bay.
- Auto-update from a `kiosk-v*` release.
- Remote-support agent, if MeshCentral is configured.
