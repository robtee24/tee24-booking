import { useEffect, useState } from 'react';
import { kiosk, isErr, useKioskState } from '../shared/bridge';
import type { UpdatePhase } from '../shared/types';
import { Splash } from './Splash';
import { Home } from './Home';
import { Setup } from './Setup';
import { Settings } from './Settings';
import { SetupHelp } from './SetupHelp';

type Screen = 'home' | 'setup-help' | 'settings';
type Phase = UpdatePhase | { phase: 'done'; version: string } | { phase: 'boot' };

export function App() {
  const state = useKioskState();
  const [update, setUpdate] = useState<Phase>({ phase: 'boot' });
  const [screen, setScreen] = useState<Screen>('home');

  useEffect(() => kiosk.onUpdate((p) => setUpdate(p as Phase)), []);

  // Main sends 'done' once the startup update check resolves. In dev (not packaged)
  // it resolves immediately; if the renderer loaded late we may have missed it, so
  // treat a populated state as "booted" after a short grace period.
  const [grace, setGrace] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGrace(true), 2500);
    return () => clearTimeout(t);
  }, []);
  // Once booted, stay booted: later background checks ('checking', 'none') must
  // not bring the splash back. A download/install does take over the screen.
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    if (update.phase === 'done' || update.phase === 'none' || update.phase === 'error' || update.phase === 'refused' || (grace && update.phase === 'boot')) setBooted(true);
  }, [update, grace]);
  const updating = update.phase === 'downloading' || update.phase === 'installing';

  // "New Update Available" on the home screen. Kept here because Home is replaced
  // by the "Updating…" screen while the download runs, and what happened has to
  // be on the home screen when it comes back (if the kiosk did not restart).
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  useEffect(() => {
    if (!updateNote) return;
    const t = setTimeout(() => setUpdateNote(null), 2 * 60_000);
    return () => clearTimeout(t);
  }, [updateNote]);
  async function updateNow() {
    if (updateBusy) return;
    setUpdateBusy(true);
    setUpdateNote(null);
    const r = await kiosk.updateNow();
    setUpdateBusy(false);
    if (isErr(r)) return setUpdateNote(r.error);
    const result = (r as { result: string }).result;
    if (result === 'updated') return; // the installer is running; the kiosk is about to restart
    setUpdateNote(
      result === 'current'
        ? 'This kiosk is already on the latest version.'
        : result === 'refused'
          ? 'Windows would not start the update, so the kiosk is staying on this version. It will try again by itself. Please let the Tee24 team know.'
          : 'The update could not be downloaded. Check the connection and try again in a few minutes.',
    );
  }

  if (!state || !booted || updating) return <Splash phase={update} />;

  if (!state.registered) {
    return <Setup onDone={() => setScreen('home')} />;
  }

  if (screen === 'settings') return <Settings state={state} onClose={() => setScreen('home')} />;
  if (screen === 'setup-help') return <SetupHelp state={state} onClose={() => setScreen('home')} />;
  return (
    <Home
      state={state}
      update={{ available: state.update ?? null, busy: updateBusy, note: updateNote, start: updateNow }}
      onSetupHelp={() => setScreen('setup-help')}
      onSettings={() => setScreen('settings')}
    />
  );
}
