import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { NativeExecutor } from '../NativeExecutor.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('NativeExecutor', () => {
  it('keeps generated output files reachable when it creates the output directory', async () => {
    const executor = new NativeExecutor();

    const result = await executor.run(
      {
        mode: 'shell',
        shellScript: 'mkdir -p /output/nested && printf ok > /output/nested/result.txt',
        preview: '',
        inputBindings: [],
      },
      {},
      () => {},
    );

    tempDirs.push(path.dirname(path.dirname(result.outputFiles[0] ?? '')));

    expect(result.exitCode).toBe(0);
    expect(result.outputFiles).toHaveLength(1);
    expect(result.outputFiles[0]).toMatch(/nested[/\\]result\.txt$/);
    expect(fs.readFileSync(result.outputFiles[0], 'utf8')).toBe('ok');
  });

  it('captures argv commands without routing through a shell', async () => {
    const marker = path.join(makeTempDir('clui-native-capture-'), 'created');
    const executor = new NativeExecutor();

    const result = await executor.capture([
      process.execPath,
      '-e',
      'console.log(process.argv[1])',
      `value;require('fs').writeFileSync(${JSON.stringify(marker)}, 'bad')`,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('value;require');
    expect(fs.existsSync(marker)).toBe(false);
  });
});
