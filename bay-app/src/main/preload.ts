import { contextBridge, ipcRenderer } from 'electron';

/**
 * Renderer ↔ main bridge. Every call is a request/response over IPC; no Node
 * APIs are exposed to the page. The admin bearer token never leaves main.
 */
const api = {
  // State stream
  getState: () => ipcRenderer.invoke('kiosk:getState'),
  onState: (cb: (state: unknown) => void) => {
    const handler = (_e: unknown, s: unknown) => cb(s);
    ipcRenderer.on('kiosk:state', handler);
    return () => {
      ipcRenderer.removeListener('kiosk:state', handler);
    };
  },
  onUpdate: (cb: (p: unknown) => void) => {
    const handler = (_e: unknown, p: unknown) => cb(p);
    ipcRenderer.on('kiosk:update', handler);
    return () => {
      ipcRenderer.removeListener('kiosk:update', handler);
    };
  },

  // Player actions
  play: () => ipcRenderer.invoke('kiosk:play'),
  /** Sign the member out, close GSPro and the launch-monitor software and return to the kiosk home screen. */
  signOut: () => ipcRenderer.invoke('kiosk:signOut'),
  /** Phone number on the sign-in modal. `minutes`: how long to reserve a free bay for, once the server has offered durations. */
  sessionSignIn: (phone: string, minutes?: number | null) => ipcRenderer.invoke('kiosk:sessionSignIn', phone, minutes ?? null),
  /** Cancel on the Play sign-in: GSPro closes again. */
  sessionCancel: () => ipcRenderer.invoke('kiosk:sessionCancel'),
  /** "Start playing" on the summary after sign-in. `play` starts GSPro if it is not running. */
  sessionDone: (play?: boolean) => ipcRenderer.invoke('kiosk:sessionDone', !!play),
  /** The three questions about the bay, asked after "Start playing". The modal closes at once; the answers are sent behind it. */
  bayCheckSubmit: (answers: { clean: boolean; dirtyItems: string[]; leftBehind: boolean; leftItems: string[]; leftOther: string; workingOrder: boolean; brokenItems: string[] }) =>
    ipcRenderer.invoke('kiosk:bayCheckSubmit', answers),
  /** Five minutes left: add `minutes` to the reservation being played. */
  extendReservation: (minutes: number) => ipcRenderer.invoke('kiosk:extendReservation', minutes),
  /** "No thanks" on the offer of more time, or closing the note that says time was added. */
  extendDismiss: () => ipcRenderer.invoke('kiosk:extendDismiss'),
  sessionAddMember: (phone: string) => ipcRenderer.invoke('kiosk:sessionAddMember', phone),
  sessionAddGuest: () => ipcRenderer.invoke('kiosk:sessionAddGuest'),
  openOverlay: (mode: 'help' | 'schedule' | 'export' | 'league' | 'signout' | 'none') => ipcRenderer.invoke('kiosk:overlay', mode),
  /** Tuck the in-game strip against the screen edge (true) or bring its buttons back (false). */
  setToolbarCollapsed: (collapsed: boolean) => ipcRenderer.invoke('kiosk:toolbarCollapsed', !!collapsed),
  acceptUpcoming: (bookingId: string) => ipcRenderer.invoke('kiosk:acceptUpcoming', bookingId),
  getSchedule: (dateISO?: string) => ipcRenderer.invoke('kiosk:schedule', dateISO),
  getHelp: () => ipcRenderer.invoke('kiosk:help'),
  // GSPro shot-data export → Tee24 app / email
  findExports: () => ipcRenderer.invoke('kiosk:findExports'),
  sendExports: (input: { paths: string[]; delivery: 'APP' | 'EMAIL' | 'BOTH'; bookingId?: string | null; phone?: string | null; email?: string | null }) =>
    ipcRenderer.invoke('kiosk:sendExports', input),
  // Too-many-players modal
  /** "System Mistake" (all players are authorized): play on, flagged for a manual review. */
  playersAuthorize: () => ipcRenderer.invoke('kiosk:playersAuthorize'),
  playersAddMember: (phone: string) => ipcRenderer.invoke('kiosk:playersAddMember', phone),
  /** One more guest for the guest fee, billed to the signed-in member. */
  playersAddGuest: (count: number) => ipcRenderer.invoke('kiosk:playersAddGuest', count),
  playersSnooze: () => ipcRenderer.invoke('kiosk:playersSnooze'),
  playersDismiss: () => ipcRenderer.invoke('kiosk:playersDismiss'),
  cancelRestart: () => ipcRenderer.invoke('kiosk:cancelRestart'),
  /** "New Update Available" on the home screen: download and install the latest kiosk now. No admin sign-in. */
  updateNow: () => ipcRenderer.invoke('kiosk:updateNow'),
  // League
  leagues: (force?: boolean) => ipcRenderer.invoke('kiosk:leagues', !!force),
  leagueLookup: (leagueId: string, phone: string, weekId?: string | null) => ipcRenderer.invoke('kiosk:leagueLookup', leagueId, phone, weekId ?? null),
  leagueCheck: (leagueId: string, weekId?: string | null) => ipcRenderer.invoke('kiosk:leagueCheck', leagueId, weekId ?? null),
  leagueJoin: (leagueId: string, phone: string, displayName?: string | null) => ipcRenderer.invoke('kiosk:leagueJoin', leagueId, phone, displayName ?? null),
  leagueSubmit: (input: { leagueId: string; weekId: string | null; entries: { phone: string; name: string; play?: 'MONEY' | 'FREE' }[] }) => ipcRenderer.invoke('kiosk:leagueSubmit', input),

  // Admin (phone-number sign-in)
  adminSignIn: (phone: string) => ipcRenderer.invoke('admin:signIn', phone),
  adminSession: () => ipcRenderer.invoke('admin:session'),
  adminSignOut: () => ipcRenderer.invoke('admin:signOut'),
  /** "Enable This Bay" on the Out of Order screen: an admin's phone number puts the bay back in service. The sign-in is not kept. */
  enableBay: (phone: string) => ipcRenderer.invoke('admin:enableBay', phone),
  adminRegister: (locationId: string, bayNumber: number, force?: boolean) =>
    ipcRenderer.invoke('admin:register', locationId, bayNumber, !!force),
  adminUnregister: () => ipcRenderer.invoke('admin:unregister'),
  adminPatchBay: (patch: { name?: string | null; launchMonitor?: string; setupNotes?: string | null }) =>
    ipcRenderer.invoke('admin:patchBay', patch),
  adminSaveLocal: (patch: Record<string, unknown>) => ipcRenderer.invoke('admin:saveLocal', patch),
  adminBrowseExe: (title: string) => ipcRenderer.invoke('admin:browseExe', title),
  adminLaunch: (which: 'launchMonitor' | 'gspro') => ipcRenderer.invoke('admin:launch', which),
  adminPathsExist: () => ipcRenderer.invoke('admin:pathsExist'),
  // IDRA tools (calibration / updates inside the GolfIn Launcher)
  adminIdraTool: (tool: 'calibration' | 'updates') => ipcRenderer.invoke('admin:idraTool', tool),
  idraToolDone: () => ipcRenderer.invoke('admin:idraToolDone'),
  adminDetectGolfin: () => ipcRenderer.invoke('admin:detectGolfin'),
  adminScreenTest: () => ipcRenderer.invoke('admin:screenTest'),
  adminWipeCoursesNow: () => ipcRenderer.invoke('admin:wipeCoursesNow'),
  adminLockdownStatus: () => ipcRenderer.invoke('admin:lockdownStatus'),
  adminLockdownSet: (on: boolean) => ipcRenderer.invoke('admin:lockdownSet', on),
  adminPcSetupStatus: () => ipcRenderer.invoke('admin:pcSetupStatus'),
  adminPcSetupApply: (opts: { groups: string[]; tune: boolean }) => ipcRenderer.invoke('admin:pcSetupApply', opts),
  adminPcSetupUndo: () => ipcRenderer.invoke('admin:pcSetupUndo'),
  adminRemoteStatus: () => ipcRenderer.invoke('admin:remoteStatus'),
  adminRemoteInstall: () => ipcRenderer.invoke('admin:remoteInstall'),
  adminRemoteUninstall: () => ipcRenderer.invoke('admin:remoteUninstall'),
  adminCheckUpdates: () => ipcRenderer.invoke('admin:checkUpdates'),
  adminRestart: () => ipcRenderer.invoke('admin:restart'),
  adminQuit: () => ipcRenderer.invoke('admin:quit'),
  adminOpenExternal: (url: string) => ipcRenderer.invoke('admin:openExternal', url),
  onProgress: (cb: (msg: string) => void) => {
    const handler = (_e: unknown, m: string) => cb(m);
    ipcRenderer.on('admin:progress', handler);
    return () => {
      ipcRenderer.removeListener('admin:progress', handler);
    };
  },
};

contextBridge.exposeInMainWorld('kiosk', api);

export type KioskBridge = typeof api;
