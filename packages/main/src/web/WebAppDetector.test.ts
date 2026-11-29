import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WebAppDetector } from './WebAppDetector.js';

describe('WebAppDetector', () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-web-detector-'));
  });

  afterEach(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  it('detects a Vite application and its local setup script', () => {
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
      scripts: { dev: 'vite', 'setup:local': 'node scripts/download-models.mjs' },
      dependencies: { vite: '^7.0.0' },
    }));

    expect(WebAppDetector.detect(repoDir)).toEqual({
      packageManager: 'npm',
      startScript: 'dev',
      setupScript: 'setup:local',
      framework: 'vite',
    });
  });

  it('does not misclassify a Node CLI with a bin entry', () => {
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
      bin: { tool: 'cli.js' },
      scripts: { dev: 'vite' },
      dependencies: { vite: '^7.0.0' },
    }));

    expect(WebAppDetector.detect(repoDir)).toBeNull();
  });

  it('does not classify a library without a web server script', () => {
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
      scripts: { test: 'vitest' },
      dependencies: { react: '^19.0.0' },
    }));

    expect(WebAppDetector.detect(repoDir)).toBeNull();
  });
});
