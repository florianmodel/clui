#!/usr/bin/env node
import { accessSync, realpathSync, existsSync, symlinkSync, constants, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, basename, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { queryCases, outputExtension, validateOutput, verifyPdfPages } from './benchmark-lib.mjs';
import { createFixture, createPdfInputs } from './benchmark-fixtures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function argumentsFor(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--strict') { options.strict = true; continue; }
    if (!['--executable', '--tools-dir', '--projects', '--report'].includes(key) || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('Usage: node scripts/benchmark-electron.mjs --executable PATH --tools-dir PATH [--projects ID,ID | --strict] [--report PATH]');
    }
    options[key.slice(2)] = argv[++i];
  }
  if (!options.executable || !options['tools-dir'] || (options.strict && options.projects)) {
    throw new Error('Provide --executable and --tools-dir. --strict requires all projects.');
  }
  return options;
}

function searchResult(projectId) {
  const [owner, repo] = projectId.split('--');
  return { owner, repo, fullName: owner + '/' + repo, description: 'Benchmark',
    language: 'unknown', stars: 0, topics: [], lastUpdated: '', htmlUrl: 'https://github.com/' + owner + '/' + repo };
}

/** Exercise the real home, recommendation and job screens without opening system file dialogs. */
async function checkDiscovery(page, requests) {
  const limits = { timeout: 10000 };
  for (const { query, id } of requests) {
    try {
      const field = page.locator('.home__input');
      await field.fill(query, limits);
      await field.press('Enter', limits);
      await page.locator('.pf-card--recommended .pf-card__action').click(limits);
      const selected = await page.locator('form.gf-form').getAttribute('data-workflow-id', limits);
      if (selected !== id) throw new Error('Opened ' + selected + ' instead of ' + id);
      await page.locator('.sb__new').click(limits);
    } catch (error) {
      throw new Error('Offline discovery failed for ' + query + '. ' + error.message);
    }
  }
}

/** Runs exclusively through the packaged app's contextBridge. */
async function runThroughApp(page, request, mode = 'run') {
  return page.evaluate(async ({ request, mode }) => {
    const api = window.electronAPI;
    const early = new Map();
    let accept;
    let complete;
    const done = new Promise((resolve, reject) => {
      accept = resolve;
      complete = reject;
    });
    let id;
    const unsubscribe = api.on.complete(event => {
      if (!id) early.set(event.runId, event);
      else if (event.runId === id) accept(event);
    });
    let timer;
    try {
      const start = await api.exec.schemaRun(request);
      if (!start.ok || !start.runId) return { start };
      id = start.runId;
      if (early.has(id)) accept(early.get(id));
      if (mode === 'cancel') await api.exec.cancel();
      timer = setTimeout(() => complete(new Error('Run timed out')), 180000);
      return { start, completion: await done };
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  }, { request, mode });
}

async function main() {
  const options = argumentsFor(process.argv.slice(2));
  const { CATALOG_JOBS, matchCatalogJob } = require(join(root, 'packages/shared/dist/job-catalog.js'));
  const { _electron } = await import('playwright-core');
  const { buildSync } = require('esbuild');
  const all = queryCases(CATALOG_JOBS);
  if (all.length !== 50) throw new Error('Expected 50 catalog queries, got ' + all.length);
  const known = new Set(CATALOG_JOBS.map(j => j.projectId));
  const selected = options.projects ? new Set(options.projects.split(',')) : known;
  for (const id of selected) if (!known.has(id)) throw new Error('Unknown project: ' + id);
  const cases = all.filter(c => selected.has(c.projectId));
  const tools = resolve(options['tools-dir']);
  const qpdf = join(tools, 'qpdf');
  let ffprobe;
  try { accessSync(join(tools, 'ffprobe'), constants.X_OK); ffprobe = join(tools, 'ffprobe'); } catch { /* Signature checks remain available. */ }
  if (options.strict && !ffprobe) throw new Error('The full benchmark requires ffprobe.');
  const executable = resolve(options.executable);
  accessSync(executable, constants.X_OK);
  // Fail before invoking install if any requested binary is unavailable.
  for (const id of selected) {
    const job = CATALOG_JOBS.find(j => j.projectId === id);
    const binary = job.workflow.execute.executable;
    const file = join(tools, binary);
    accessSync(file, constants.X_OK);
    const args = ['convert', 'ffmpeg'].includes(binary) ? ['-version'] : binary === 'pdf2docx' ? ['--help'] : ['--version'];
    execFileSync(file, args, { timeout: 15000, stdio: 'pipe' });
  }
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'clui-benchmark-')));
  const report = { selected: [...selected], cases: [], checks: {}, ok: false };
  let app;
  try {
    const userData = join(temp, 'user-data');
    mkdirSync(userData);
    // Exercise the real sandbox policy for a managed runtime. Link only
    // the disposable store created by prepare-benchmark-tools.
    const store = dirname(tools);
    if (basename(tools) === 'bin' && existsSync(join(store, '.clui-benchmark-store'))) {
      symlinkSync(store, join(userData, 'tools'), 'dir');
    }
    const home = join(temp, 'home');
    mkdirSync(home);
    const fixtureModule = join(temp, 'samples.cjs');
    buildSync({ entryPoints: [join(root, 'packages/main/src/projects/SampleFiles.ts')],
      bundle: true, platform: 'node', format: 'cjs', outfile: fixtureModule });
    const { writeSampleFile } = require(fixtureModule);
    const launch = async () => {
      const electron = await _electron.launch({
        executablePath: executable,
        args: ['--user-data-dir=' + userData, '--disable-background-networking'],
        env: { PATH: [tools, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
          HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
          TMPDIR: temp, LANG: 'en_US.UTF-8' },
        timeout: 60000,
      });
      const actual = await electron.evaluate(({ app }) => app.getPath('userData'));
      if (realpathSync(actual) !== realpathSync(userData)) {
        await electron.close();
        throw new Error('Packaged app did not use the isolated user-data directory: ' + actual);
      }
      // Keep hundreds of successful test runs out of Notification Center.
      await electron.evaluate(({ Notification }) => { Notification.isSupported = () => false; });
      const page = await electron.firstWindow();
      await page.waitForFunction(() => !!window.electronAPI?.projects, null, { timeout: 60000 });
      return { electron, page };
    };
    let page;
    ({ electron: app, page } = await launch());
    const schemas = new Map();
    for (const id of selected) {
      const first = cases.find(c => c.projectId === id);
      const result = await page.evaluate(async ({ info, intent }) =>
        window.electronAPI.projects.install({ owner: info.owner, repo: info.repo, searchResult: info, intent }),
      { info: searchResult(id), intent: first.query });
      if (result.meta && result.meta.schemaSource !== 'catalog') throw new Error('Setup bypassed catalog for ' + id);
      if (!result.ok || result.meta?.status !== 'ready') throw new Error('Install failed for ' + id + ': ' + (result.error ?? result.meta?.status));
      if (options.strict && result.meta?.supportTier !== 'verified') throw new Error('Catalog sample tests incomplete for ' + id);
      const saved = await page.evaluate(id => window.electronAPI.projects.get({ projectId: id }), id);
      if (!saved.ok || !saved.schema) throw new Error('Missing installed schema for ' + id);
      if (saved.schema.workflows[0]?.id !== first.id) throw new Error('Requested job was not selected first: ' + id);
      schemas.set(id, saved.schema);
    }
    const requests = [];
    for (const c of cases) {
      const match = matchCatalogJob(c.query);
      if (match?.projectId !== c.projectId || match.workflow.id !== c.id) throw new Error('Query mismatch: ' + c.query);
      const schema = schemas.get(c.projectId);
      const workflow = schema.workflows.find(w => w.id === c.id);
      if (!workflow) throw new Error('Job hidden or missing: ' + c.id);
      const index = requests.length;
      const dir = join(temp, 'case-' + index);
      const inputs = c.id === 'pdf_merge' || c.id === 'pdf_split'
        ? createPdfInputs(writeSampleFile, join(dir, 'input'), c.id, qpdf)
        : { file: createFixture(writeSampleFile, workflow.steps[0].accept, join(dir, 'input')) };
      const outputDir = join(dir, 'output');
      mkdirSync(outputDir);
      requests.push({ ...c, workflow, request: { workflow, dockerImage: schema.dockerImage,
        inputs, outputDir, projectId: c.projectId }, extension: outputExtension(workflow) });
    }
    const first = requests[0].request;
    const invalid = join(temp, 'not-a-directory');
    writeFileSync(invalid, 'preserve');
    const rejected = await runThroughApp(page, { ...first, outputDir: invalid });
    if (!rejected.start?.destinationError || readFileSync(invalid, 'utf8') !== 'preserve') throw new Error('Invalid destination was not safely rejected');
    report.checks.invalidDestination = true;
    const mismatch = await runThroughApp(page, { ...first,
      workflow: { ...first.workflow, execute: { ...first.workflow.execute, outputPattern: '*.unexpected' } } });
    if (!mismatch.start?.ok || mismatch.completion?.exitCode !== -1 ||
        mismatch.completion?.outputFiles.length !== 0 || readdirSync(first.outputDir).length !== 0) {
      throw new Error('A failed output check published results or reported success.');
    }
    report.checks.rejectWrongOutput = true;
    let canceled = false;
    for (let attempt = 0; attempt < 5 && !canceled; attempt++) {
      const result = await runThroughApp(page, first, 'cancel');
      canceled = !!(result.completion?.canceled || result.start?.canceled);
    }
    if (!canceled) throw new Error('Cancellation did not stop the job');
    report.checks.cancel = true;
    for (const offline of [false, true]) {
      if (offline) {
        await page.context().setOffline(true);
        await checkDiscovery(page, requests);
        report.checks.offlineDiscovery = requests.length;
      }
      for (const c of requests) {
        const row = { query: c.query, projectId: c.projectId, job: c.id, offline, ok: false };
        try {
          const before = new Map(readdirSync(c.request.outputDir).map(name => [name, readFileSync(join(c.request.outputDir, name))]));
          const result = await runThroughApp(page, c.request);
          if (!result.start?.ok || result.completion?.exitCode !== 0 || !result.completion.outputFiles?.length) {
            throw new Error(result.completion?.error ?? result.start?.error ?? 'Job did not deliver output');
          }
          for (const file of result.completion.outputFiles) {
            if (dirname(resolve(file)) !== resolve(c.request.outputDir)) throw new Error('Output escaped destination');
            if (before.has(basename(file))) throw new Error('Output reused an existing name');
            await validateOutput(file, c.extension, { ffprobe, job: c.id });
          }
          for (const [name, bytes] of before) {
            if (!readFileSync(join(c.request.outputDir, name)).equals(bytes)) throw new Error('Existing output was overwritten');
          }
          if (c.extension === '.pdf') await verifyPdfPages(result.completion.outputFiles, qpdf);
          if (result.completion.outputFiles.length !== (c.id === 'pdf_split' ? 2 : 1)) throw new Error('Unexpected output count');
          row.ok = true;
          row.outputCount = result.completion.outputFiles.length;
        } catch (error) { row.error = String(error.message ?? error); }
        report.cases.push(row);
      }
    }
    await app.close();
    app = undefined;
    ({ electron: app, page } = await launch());
    for (const id of selected) {
      const saved = await page.evaluate(id => window.electronAPI.projects.get({ projectId: id }), id);
      if (!saved.ok || !saved.schema) throw new Error('Project missing after restart: ' + id);
    }
    const restarted = await runThroughApp(page, first);
    if (!restarted.start?.ok || restarted.completion?.exitCode !== 0) throw new Error('Run after restart failed');
    await validateOutput(restarted.completion.outputFiles[0], requests[0].extension, { ffprobe, job: requests[0].id });
    report.checks.restart = true;
    const counters = JSON.parse(readFileSync(join(userData, 'reliability.json'), 'utf8'));
    if (counters['install.ready'] !== selected.size || counters['run.succeeded'] < cases.length * 2 ||
        counters['run.failed'] < 1 || counters['run.canceled'] < 1) throw new Error('Incomplete local reliability counters');
    report.checks.localCounters = true;
    report.checks.collisionAndOffline = report.cases.every(c => c.ok);
    report.ok = report.checks.collisionAndOffline;
  } catch (error) {
    report.error = String(error.stack ?? error);
  } finally {
    if (app) await app.close().catch(() => {});
    rmSync(temp, { recursive: true, force: true });
  }
  report.summary = { queries: cases.length, attempts: report.cases.length,
    passed: report.cases.filter(row => row.ok).length, failed: report.cases.filter(row => !row.ok).length };
  if (options.report) writeFileSync(resolve(options.report), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report) + '\n');
  if (!report.ok) process.exitCode = 1;
}

main().catch(error => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error.message ?? error) }) + '\n');
  process.exitCode = 1;
});
