// Development only (macOS): `npm run dev` runs Electron's own app bundle, so
// the menu bar, Dock and app switcher say "Electron" with Electron's icon.
// This renames that local bundle to CLUI and gives it CLUI's icon. Packaged
// builds get their name and icon from electron-builder and don't need this.
//
// Runs after `npm install` and before `npm run dev`. Safe to run repeatedly;
// does nothing on other platforms or when Electron isn't installed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const plist = path.join(app, 'Contents', 'Info.plist');
const icon = path.join(root, 'build', 'icon.icns');
const NAME = 'CLUI';

if (process.platform !== 'darwin' || !fs.existsSync(plist)) process.exit(0);

const read = (key) => {
  try { return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

// The microphone prompt reads the same as in the packaged app.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const micText = pkg.build?.mac?.extendInfo?.NSMicrophoneUsageDescription;

let changed = false;
// Its own bundle id: every Electron app in development is "com.github.Electron",
// and the Dock and other system lists name that id after whichever copy they
// saw first ("Electron"). The packaged app uses build.appId itself.
const devId = `${pkg.build?.appId ?? 'com.clui.app'}.dev`;
const want = { CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleIdentifier: devId, ...(micText ? { NSMicrophoneUsageDescription: micText } : {}) };
for (const [key, value] of Object.entries(want)) {
  if (read(key) !== value) {
    execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
    changed = true;
  }
}

// Helpers follow the main id, as in packaged builds.
for (const helper of fs.existsSync(path.join(app, 'Contents', 'Frameworks')) ? fs.readdirSync(path.join(app, 'Contents', 'Frameworks')) : []) {
  const helperPlist = path.join(app, 'Contents', 'Frameworks', helper, 'Contents', 'Info.plist');
  if (!helper.endsWith('.app') || !fs.existsSync(helperPlist)) continue;
  let id = '';
  try { id = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', helperPlist], { encoding: 'utf8' }).trim(); } catch { /* unreadable */ }
  if (id && !id.startsWith(`${devId}.`)) {
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', id.replace(/^com\.github\.Electron/, devId), helperPlist]);
    changed = true;
  }
}

const iconName = read('CFBundleIconFile') || 'electron.icns';
const target = path.join(app, 'Contents', 'Resources', iconName.endsWith('.icns') ? iconName : `${iconName}.icns`);
if (fs.existsSync(icon) && (!fs.existsSync(target) || !fs.readFileSync(target).equals(fs.readFileSync(icon)))) {
  fs.copyFileSync(icon, target);
  changed = true;
}

if (changed) {
  // Editing the bundle invalidates Electron's signature; re-sign it locally
  // (ad hoc) so macOS keeps launching it.
  try {
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' });
  } catch {
    console.warn('dev-app-identity: could not re-sign Electron.app; launch may be refused.');
  }
  // Refresh Finder/Dock's cached name and icon.
  try { execFileSync('/usr/bin/touch', [app]); } catch { /* best effort */ }
  try {
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', app], { stdio: 'ignore' });
  } catch { /* best effort */ }
  console.log('dev-app-identity: development app is now named CLUI with its icon.');
}
