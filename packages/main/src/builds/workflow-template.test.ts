import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { WINDOWS_BUILD_WORKFLOW } from './workflow-template.js';

interface WorkflowStep { name?: unknown; run?: unknown }
interface ParsedWorkflow { jobs?: { build?: { steps?: WorkflowStep[] } } }
const yaml = createRequire(__filename)('js-yaml') as { load: (source: string) => unknown };

describe('WINDOWS_BUILD_WORKFLOW', () => {
  it('keeps all third-party actions pinned to immutable commits', () => {
    const refs = [...WINDOWS_BUILD_WORKFLOW.matchAll(/uses: [^@]+@([0-9a-f]+)/g)].map((match) => match[1]);

    expect(refs.length).toBeGreaterThanOrEqual(5);
    expect(refs.every((ref) => /^[0-9a-f]{40}$/.test(ref))).toBe(true);
  });

  it('builds from the selected immutable source and publishes only the fixture-tested artifact', () => {
    expect(WINDOWS_BUILD_WORKFLOW).toContain("ref: ${{ inputs.commit }}");
    expect(WINDOWS_BUILD_WORKFLOW).toContain("persist-credentials: false");
    expect(WINDOWS_BUILD_WORKFLOW).toContain("$env:PATH = \"$env:SystemRoot\\System32\"");
    expect(WINDOWS_BUILD_WORKFLOW).toContain("$manifest.verification = 'windows-fixture-passed'");
    expect(WINDOWS_BUILD_WORKFLOW).toContain("$licenseScript | python -");
    expect(WINDOWS_BUILD_WORKFLOW).not.toContain('generate_third_party_licenses.py');
    expect(WINDOWS_BUILD_WORKFLOW).toContain("recipeRevision=2");
    expect(WINDOWS_BUILD_WORKFLOW).toContain('name: clui-windows-${{ inputs.job_id }}');
    expect(WINDOWS_BUILD_WORKFLOW).toContain('needs: build');
    expect(WINDOWS_BUILD_WORKFLOW).toContain("if ($LASTEXITCODE -ne 0) { throw 'Version probe failed' }");
  });

  it('parses the workflow and executes the embedded local license generator', () => {
    const parsed = yaml.load(WINDOWS_BUILD_WORKFLOW) as ParsedWorkflow;
    const step = parsed.jobs?.build?.steps?.find((candidate) => candidate.name === 'Build the declared executable');
    expect(step?.run).toBeTypeOf('string');
    const run = step?.run as string;
    const lines = run.split('\n');
    const start = lines.findIndex((line) => line.trim() === "$licenseScript = @'");
    const end = lines.findIndex((line, index) => index > start && line.trim() === "'@");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const script = lines.slice(start + 1, end).map((line) => line.replace(/^ {10}/, '')).join('\n');
    expect(script).toMatch(/^from importlib\.metadata import distributions/m);
    const dir = mkdtempSync(`${tmpdir()}/clui-license-`);
    try {
      writeFileSync(`${dir}/LICENSE.txt`, 'Python runtime license fixture\n');
      execFileSync('python3', ['-c', `import sys; sys.base_prefix = ${JSON.stringify(dir)}\n${script}`], { cwd: dir, stdio: 'pipe' });
      const notices = readFileSync(`${dir}/THIRD_PARTY_LICENSES.txt`, 'utf8');
      expect(notices).toContain('THIRD-PARTY LICENSES');
      expect(notices).toContain('Python runtime');
      expect(notices).toContain('\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
