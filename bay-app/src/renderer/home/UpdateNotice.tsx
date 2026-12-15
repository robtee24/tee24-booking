import { useState } from 'react';
import type { AvailableUpdate } from '../shared/types';
import { DownloadIcon } from '../shared/Icons';

/** What the home screen needs to offer a kiosk update. The request itself lives in App, which stays mounted while the "Updating…" screen is up. */
export type UpdateOffer = {
  available: AvailableUpdate | null;
  /** The check has started and has not answered yet */
  busy: boolean;
  /** Why the last attempt did not update the kiosk */
  note: string | null;
  start: () => void;
};

/**
 * "New Update Available", bottom right of the home screen. Anyone can press
 * it: a later kiosk version is out and this bay has not installed it yet
 * (it would on its own within a few hours, or at the next restart). It asks
 * once before starting, because the kiosk is away for a minute or two.
 */
export function UpdateNotice({ offer, version }: { offer: UpdateOffer; version: string }) {
  const [asking, setAsking] = useState(false);
  const { available, busy, note } = offer;

  return (
    <>
      {note && <div className="update-note" role="status">{note}</div>}
      {available && (
        <button className="update-pill" disabled={busy} onClick={() => setAsking(true)}>
          {busy ? <span className="spinner" /> : <DownloadIcon size={18} />}
          {busy ? 'Checking…' : 'New Update Available'}
        </button>
      )}
      {asking && available && (
        <div className="home-modal">
          <div className="modal" style={{ width: 'min(620px, calc(100vw - 48px))' }}>
            <div className="modal-head" style={{ textAlign: 'center' }}>
              <div className="eyebrow">Version {available.version}</div>
              <h1>Update this kiosk now?</h1>
              <p>
                It downloads the new version and restarts, which takes a minute or two. Play is not available on this bay until it is back.
              </p>
              {available.refused && (
                <p style={{ fontSize: 16 }}>Windows would not start this update the last time it was tried. Pressing Update now tries again.</p>
              )}
              <p className="tiny" style={{ marginTop: 14 }}>This kiosk is on v{version}.</p>
            </div>
            <div className="modal-foot" style={{ justifyContent: 'center', marginTop: 24 }}>
              <button className="btn btn-lg" onClick={() => setAsking(false)}>Not now</button>
              <button
                className="btn btn-primary btn-lg"
                onClick={() => {
                  setAsking(false);
                  offer.start();
                }}
              >
                Update now
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
