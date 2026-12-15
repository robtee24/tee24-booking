/**
 * "Is there a newer kiosk than this one?" without downloading anything.
 *
 * The updater (updater.ts) only looks for a release when the kiosk starts and
 * every few hours after that, and a release it finds is downloaded and
 * installed on the spot. The home screen's "New Update Available" needs to
 * know sooner and more cheaply, so the kiosk also reads the small `latest.yml`
 * that sits beside the installer on the latest release: the same file, on the
 * same release, that electron-updater goes by.
 *
 * Pure (no Electron, no network), so it is tested from the web app's test
 * suite: lib/kiosk-update-check.test.ts.
 */

/** The `version:` line of an electron-builder `latest.yml`, or null when the text is not one. */
export function versionFromLatestYml(text: string): string | null {
  const m = /^version:\s*['"]?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)['"]?\s*$/m.exec(String(text ?? ''));
  return m ? m[1] : null;
}

function parts(v: string): { nums: [number, number, number]; pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/**
 * Is `candidate` a later version than `current`? Anything that is not a plain
 * x.y.z (with an optional -suffix) is never "newer": an unreadable answer must
 * not put an update button on the screen.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i];
  }
  // Same numbers: 1.6.0 is later than 1.6.0-beta.1, and two suffixes are not compared.
  return !a.pre && !!b.pre;
}
