// electron-builder afterPack hook: put the unmodified Electron executable back.
//
// electron-builder writes a hash of app.asar into the app's .exe ("updating asar
// integrity executable resource"), so every kiosk release shipped a .exe that
// had never existed before. The builds are unsigned, and Windows Smart App
// Control judges an unsigned file by asking Microsoft's cloud about that exact
// file: it allowed the 1.5.0 and 1.5.2 kiosk .exe and refused the 1.5.3 one, on
// the same PC, the same day. A refused app .exe is worse than a refused
// installer: the installer has already replaced the old kiosk by then, and
// nothing on the bay starts any more.
//
// With this hook the kiosk's .exe is byte-for-byte the Electron release's
// electron.exe, the same file in every kiosk release (until Electron itself is
// upgraded), so a bay that runs one release can run the next. Only app.asar
// changes between releases, and that is not an executable.
//
// The integrity resource is only read when the "embedded asar integrity
// validation" fuse is switched on, which this app does not do.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const electronDir = path.dirname(require.resolve('electron/package.json'));
  const stock = path.join(electronDir, 'dist', 'electron.exe');
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  if (!fs.existsSync(stock)) throw new Error(`after-pack: ${stock} is missing (was "npm ci" run?)`);
  if (!fs.existsSync(exe)) throw new Error(`after-pack: ${exe} is missing`);

  // The packaged Electron must be the one in node_modules, or the stock .exe would
  // not belong to this package: its libraries have to be the same files.
  const stockVersion = require('electron/package.json').version;
  for (const dll of ['ffmpeg.dll', 'libEGL.dll', 'libGLESv2.dll', 'vk_swiftshader.dll']) {
    if (sha256(path.join(context.appOutDir, dll)) !== sha256(path.join(electronDir, 'dist', dll))) {
      throw new Error(`after-pack: ${dll} differs from node_modules/electron/dist; not replacing the .exe`);
    }
  }

  const before = sha256(exe);
  fs.copyFileSync(stock, exe);
  console.log(`  • after-pack: ${path.basename(exe)} is the stock Electron ${stockVersion} executable again`);
  console.log(`      was sha256 ${before}`);
  console.log(`      now sha256 ${sha256(exe)}`);
};
