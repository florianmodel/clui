// Populate a disposable benchmark directory using exactly the production pins.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const base = process.argv[2];
if (!base) throw new Error('Provide a fresh benchmark tools directory.');
const root = resolve(base);
mkdirSync(root, { mode: 0o700 });
const result = await build({
  entryPoints: ['packages/main/src/tools/index.ts'], bundle: true, write: false,
  platform: 'node', format: 'cjs', external: ['electron'],
});
const mod = { exports: {} };
const require = createRequire(import.meta.url);
new Function('module', 'exports', 'require', result.outputFiles[0].text)(mod, mod.exports,
  id => id === 'electron' ? { app: { getPath: () => root } } : require(id));
const { ManagedToolStore, PythonToolInstaller, findManagedTool, MANAGED_PYTHON_TOOLS } = mod.exports;
const store = new ManagedToolStore(root);
const python = new PythonToolInstaller(store, root);
const bin = join(root, 'bin');
mkdirSync(bin);
for (const tool of [findManagedTool('jgm--pandoc'), ...MANAGED_PYTHON_TOOLS]) {
  const installer = tool.package ? python : store;
  const path = await installer.install(tool, tool.projectKey, line => console.log(line));
  symlinkSync(path, join(bin, tool.binary));
}
writeFileSync(join(root, '.clui-benchmark-store'), '', { flag: 'wx', mode: 0o600 });
