import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { extractFile, listPackage } from '@electron/asar';
import fusesModule from '@electron/fuses';

const { FuseV1Options, getCurrentFuseWire } = fusesModule;
// How a fuse is stored in the binary: the characters '0' and '1'.
const OFF = 48;
const ON = 49;

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'));
const outputDir = resolve(process.argv[2] ?? join(projectDir, 'dist-electron'));
if (!existsSync(outputDir)) throw new Error(`Packaging output does not exist: ${outputDir}`);

// electron-builder writes mac/ and mac-arm64/ beneath its output directory.
const apps = [];
for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = join(outputDir, entry.name);
  if (entry.name.endsWith('.app')) apps.push(directory);
  else for (const child of readdirSync(directory, { withFileTypes: true })) {
    if (child.isDirectory() && child.name.endsWith('.app')) apps.push(join(directory, child.name));
  }
}
if (apps.length === 0) {
  throw new Error(`No .app bundle found in ${outputDir}; run npm run package:mac:dir first`);
}

const packagedArchitectures = new Set();
for (const app of apps) {
  const executable = join(app, 'Contents', 'MacOS', 'CLUI');
  const asar = join(app, 'Contents', 'Resources', 'app.asar');
  const plist = join(app, 'Contents', 'Info.plist');
  for (const required of [executable, asar, plist]) {
    if (!existsSync(required)) throw new Error(`Missing packaged file: ${required}`);
  }
  if (!statSync(executable).isFile()) throw new Error(`Packaged executable is not a file: ${executable}`);
  const architectures = execFileSync('lipo', ['-archs', executable], { encoding: 'utf8' }).trim().split(/\s+/);
  for (const architecture of architectures) packagedArchitectures.add(architecture);
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  if (info.CFBundleIdentifier !== project.build.appId || info.CFBundleShortVersionString !== project.version) {
    throw new Error(`Incorrect packaged app identity or version: ${app}`);
  }
  if (!info.CFBundleIconFile || !existsSync(join(app, 'Contents', 'Resources', info.CFBundleIconFile))) {
    throw new Error(`Packaged app icon is missing: ${app}`);
  }
  // The signed app must not double as a plain Node.js, nor load replaced code.
  // The inspector stays on: the packaged benchmark drives the app through it.
  const fuses = await getCurrentFuseWire(app);
  for (const [name, state] of [
    ['RunAsNode', OFF], ['EnableNodeOptionsEnvironmentVariable', OFF],
    ['EnableEmbeddedAsarIntegrityValidation', ON], ['OnlyLoadAppFromAsar', ON],
  ]) {
    if (fuses[FuseV1Options[name]] !== state) throw new Error(`Electron fuse ${name} is not set as required: ${app}`);
  }
  const packaged = JSON.parse(extractFile(asar, 'package.json').toString('utf8'));
  if (packaged.version !== project.version || packaged.main !== project.main) throw new Error(`Incorrect packaged manifest: ${app}`);
  const files = new Set(listPackage(asar).map((name) => name.replace(/^\//, '')));
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const requiredCode = [project.main, 'packages/main/dist/preload.js', 'packages/renderer/dist/index.html'];
  const html = extractFile(asar, 'packages/renderer/dist/index.html').toString('utf8');
  for (const match of html.matchAll(/(?:src|href)=["']\.?\/(assets\/[^"']+)["']/g)) {
    requiredCode.push(`packages/renderer/dist/${match[1]}`);
  }
  if (!requiredCode.some((name) => name.endsWith('.css')) || !requiredCode.some((name) => name.includes('/assets/') && name.endsWith('.js'))) {
    throw new Error(`Renderer asset references are missing: ${app}`);
  }
  // Lazy screens are referenced by JS, so checking index.html alone misses them.
  for (const asset of readdirSync(join(projectDir, 'packages/renderer/dist/assets'))) {
    requiredCode.push(`packages/renderer/dist/assets/${asset}`);
  }
  for (const file of new Set(requiredCode)) {
    if (!files.has(file)) throw new Error(`Missing ASAR entry: ${file}`);
    if (hash(extractFile(asar, file)) !== hash(readFileSync(join(projectDir, file)))) {
      throw new Error(`Packaged code is stale: ${file}; rebuild the package`);
    }
  }
  const scriptDir = 'packages/main/src/analyzer/analyzer-scripts';
  for (const script of readdirSync(join(projectDir, scriptDir)).filter((name) => name.endsWith('.py'))) {
    const resource = join(app, 'Contents', 'Resources', 'analyzer-scripts', script);
    if (!existsSync(resource) || hash(readFileSync(resource)) !== hash(readFileSync(join(projectDir, scriptDir, script)))) {
      throw new Error(`Analyzer resource is missing or stale: ${script}`);
    }
  }
}

for (const architecture of ['arm64', 'x86_64']) {
  if (!packagedArchitectures.has(architecture)) {
    throw new Error(`No packaged app contains the ${architecture} architecture`);
  }
}

console.log(`Validated ${apps.length} macOS app bundle(s) in ${outputDir}`);
