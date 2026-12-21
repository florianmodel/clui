import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queryCases, outputExtension, validateOutput } from './benchmark-lib.mjs';
import { textPng, createFixture } from './benchmark-fixtures.mjs';

test('query cases cover each job before aliases', () => {
  const jobs = [
    { projectId: 'a', workflow: { id: 'one' }, queries: ['first', 'alias'] },
    { projectId: 'b', workflow: { id: 'two' }, queries: ['second'] },
  ];
  assert.deepEqual(queryCases(jobs, 3).map(c => c.query), ['first', 'second', 'alias']);
  assert.equal(outputExtension({ execute: { outputPattern: '*.png' } }), '.png');
  assert.throws(() => outputExtension({ execute: {} }));
});

test('checks actual content, fixture dimensions, and malformed outputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clui-benchmark-test-'));
  try {
    const png = createFixture(() => null, '.png', dir);
    assert.deepEqual(await validateOutput(png, '.png'), { bytes: textPng().length });
    const bytes = textPng();
    assert.equal(bytes.readUInt32BE(16), 900);
    assert.equal(bytes.readUInt32BE(20), 220);
    await assert.rejects(validateOutput(png, '.png', { job: 'png_small' }), /dimensions/);
    const bad = join(dir, 'bad.png');
    await writeFile(bad, 'not a PNG');
    await assert.rejects(validateOutput(bad, '.png'), /Invalid/);
    const json = join(dir, 'data.json');
    await writeFile(json, '{"valid":true}');
    await validateOutput(json, '.json');
    await writeFile(json, '{');
    await assert.rejects(validateOutput(json, '.json'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
