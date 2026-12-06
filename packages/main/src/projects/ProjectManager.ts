import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type {
  ProjectMeta,
  ProjectStatus,
  InstallProgressEvent,
  SearchResult,
  UISchema,
  VerificationCheck,
} from '@gui-bridge/shared';
import type { IExecutor } from '../executor/IExecutor.js';
import { describeExecution } from '@gui-bridge/shared';
import { DockerManager } from '../docker/DockerManager.js';
import { ImageBuilder } from '../docker/ImageBuilder.js';
import { ProjectCloner } from '../github/ProjectCloner.js';
import { StackDetector } from '../analyzer/StackDetector.js';
import { Analyzer } from '../analyzer/Analyzer.js';
import { NativeAnalyzer } from '../analyzer/NativeAnalyzer.js';
import type { ILLMClient } from '../analyzer/LLMClient.js';
import { TemplateRegistry } from '../registry/index.js';
import { KnownToolRegistry, NativeInstallManager } from '../native/index.js';
import type { KnownToolEntry } from '../native/KnownToolRegistry.js';
import { getProjectsDir } from '../paths.js';
import { ExecutorRouter } from '../executor/ExecutorRouter.js';
import { chooseInstallMode } from './install-mode.js';
import { findManagedNodeTool, findManagedPythonTool, findManagedTool, managedToolStore, nodeToolInstaller, pythonToolInstaller, type ManagedToolStore, type NodeToolInstaller, type PythonToolInstaller } from '../tools/index.js';
import { InstallStateStore } from './InstallStateStore.js';
import { WorkflowVerifier } from './WorkflowVerifier.js';
import { SchemaValidator } from '../analyzer/SchemaValidator.js';
import { sanitizeIntent } from '../analyzer/prompts/generate-schema.js';
import type { RawCompletionClient } from '../analyzer/WorkflowRepair.js';
import { SmokeTester, type SmokeConsent } from './SmokeTester.js';
import { sandboxAvailable } from '../executor/sandbox-profile.js';
import { sampleExtensions, writeSampleFile } from './SampleFiles.js';
import { WebAppDetector, WebAppRuntime } from '../web/index.js';

const execFileAsync = promisify(execFile);
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;

export interface ProjectManagerOptions {
  /**
   * Invoked before a detected web application's repository scripts (npm
   * install/setup) run on the host. Returning false aborts the installation.
   */
  confirmWebAppScripts?: (info: { repo: string; scripts: string[] }) => Promise<boolean>;
}

/** Per-install inputs that come from the person, not from the project. */
export interface InstallExtras {
  /** What the person asked for, in their words (untrusted: only reaches the prompt). */
  intent?: string;
  /**
   * Main-process consent for trying the new jobs on sample files. Without it
   * jobs are left untested (never run without the person's consent).
   */
  confirmSmokeTest?: (consent: SmokeConsent) => Promise<boolean>;
}

/**
 * Sample runs need no question when they are sealed: no network, writes only
 * to their own temp folders. Where the sandbox is unavailable they are skipped
 * (jobs stay usable, just untested).
 */
const confirmIfSandboxed = async (): Promise<boolean> => sandboxAvailable();

interface SmokeContext {
  llm: ILLMClient | null;
  intent?: string;
  confirm?: InstallExtras['confirmSmokeTest'];
  send: (stage: InstallProgressEvent['stage'], message: string) => void;
}

export class ProjectManager {
  private projectsDir: string;
  private cloner: ProjectCloner;
  private imageBuilder: ImageBuilder;
  private docker: DockerManager;
  private registry: TemplateRegistry;
  private nativeInstall: NativeInstallManager;
  private managedTools: ManagedToolStore;
  private pythonTools: PythonToolInstaller;
  private nodeTools: NodeToolInstaller;
  private installState = new InstallStateStore();
  private verifier = new WorkflowVerifier();
  private executorRouter: ExecutorRouter;
  private webApps = new WebAppRuntime();
  private schemaValidator = new SchemaValidator();
  private readonly confirmWebAppScripts?: ProjectManagerOptions['confirmWebAppScripts'];
  /** Serializes install/update/remove per project id. */
  private projectLocks = new Map<string, Promise<unknown>>();

  constructor(docker: DockerManager, private scriptsDir: string, options?: ProjectManagerOptions) {
    this.docker = docker;
    this.projectsDir = getProjectsDir();
    this.cloner = new ProjectCloner();
    this.imageBuilder = new ImageBuilder();
    this.registry = new TemplateRegistry();
    this.nativeInstall = new NativeInstallManager();
    this.managedTools = managedToolStore();
    this.pythonTools = pythonToolInstaller();
    this.nodeTools = nodeToolInstaller();
    this.executorRouter = new ExecutorRouter(docker);
    this.confirmWebAppScripts = options?.confirmWebAppScripts;
  }

  /**
   * Run an operation while holding the per-project lock. Operations for the
   * same project are serialized, so a concurrent install cannot corrupt a
   * clone mid-flight and remove/update cannot race an active install.
   */
  private readonly installsInFlight = new Map<string, Promise<ProjectMeta>>();

  private async withProjectLock<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.projectLocks.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const current = previous.catch(() => {}).then(() => held);
    this.projectLocks.set(projectId, current);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      void current.catch(() => {}).then(() => {
        if (this.projectLocks.get(projectId) === current) this.projectLocks.delete(projectId);
      });
    }
  }

  /** Write JSON via temp file + rename so crashes never leave truncated files. */
  private writeJsonAtomic(filePath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  /**
   * Full installation pipeline:
   * clone → detect → registry check → build image → analyze CLI → generate UI schema.
   * Emits progress events via onProgress callback.
   *
   * Registry check (step 2.5): silently fetches a pre-generated schema from the community
   * registry. If found, the analyze + LLM-generate steps are skipped (saving ~25s + API cost).
   * Known tools are installed natively when possible; otherwise a Docker image is built.
   */
  async install(
    owner: string,
    repo: string,
    searchResult: SearchResult,
    llmClient: ILLMClient | null,
    onProgress: (event: InstallProgressEvent) => void,
    extras?: InstallExtras,
  ): Promise<ProjectMeta> {
    if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') {
      throw new Error('Invalid GitHub repository identifier.');
    }
    const projectId = `${owner}--${repo}`;
    // A second request for a setup that is already running joins it instead
    // of starting over (double-clicks, a screen mounted twice, retries).
    const inFlight = this.installsInFlight.get(projectId);
    if (inFlight) return inFlight;
    const run = this.withProjectLock(projectId, () =>
      this.doInstall(owner, repo, projectId, searchResult, llmClient, onProgress, extras),
    ).finally(() => this.installsInFlight.delete(projectId));
    this.installsInFlight.set(projectId, run);
    return run;
  }

  private async doInstall(
    owner: string,
    repo: string,
    projectId: string,
    searchResult: SearchResult,
    llmClient: ILLMClient | null,
    onProgress: (event: InstallProgressEvent) => void,
    extras?: InstallExtras,
  ): Promise<ProjectMeta> {
    const imageTag = `gui-bridge-${projectId}`.toLowerCase();
    const knownEntry = KnownToolRegistry.lookup(projectId);

    const send = (
      stage: InstallProgressEvent['stage'],
      message: string,
    ) => {
      this.installState.update(projectId, stage, message);
      onProgress({ projectId, stage, message });
    };
    const smoke: SmokeContext = { llm: llmClient, intent: sanitizeIntent(extras?.intent), confirm: extras?.confirmSmokeTest ?? confirmIfSandboxed, send };

    try {
      // Step 1: Clone
      send('cloning', `Cloning ${owner}/${repo}…`);
      const { repoDir, commitSha } = await this.cloner.clone(owner, repo, (msg) => send('cloning', msg));

      // Step 2: Detect stack
      send('detecting', 'Detecting project type…');
      const stack = StackDetector.detect(repoDir);
      send('detecting', `Detected: ${stack.language}${stack.framework && stack.framework !== 'unknown' ? ` + ${stack.framework}` : ''}`);

      // Web repositories have a runnable UI already. They should not be forced
      // through the CLI analyzer/schema pipeline.
      const webApp = WebAppDetector.detect(repoDir);
      if (webApp) {
        // npm install/setup executes repository-controlled lifecycle scripts on
        // the host. Require an explicit, per-install user consent.
        const scripts = [
          `npm ${fs.existsSync(path.join(repoDir, 'package-lock.json')) ? 'ci' : 'install'}`,
          webApp.setupScript ? `npm run ${webApp.setupScript}` : null,
          webApp.startScript ? `npm run ${webApp.startScript} (at launch)` : null,
        ].filter((value): value is string => !!value);
        if (this.confirmWebAppScripts) {
          const approved = await this.confirmWebAppScripts({ repo, scripts });
          if (!approved) {
            throw new Error('Installation canceled — repository scripts were not approved.');
          }
        }
        send('installing', 'Preparing the local web application…');
        await this.webApps.install(projectId, repoDir, webApp, (message) => send('installing', message));

        const meta: ProjectMeta = {
          projectId,
          owner,
          repo,
          fullName: `${owner}/${repo}`,
          description: searchResult.description,
          language: searchResult.language,
          stars: searchResult.stars,
          installedAt: new Date().toISOString(),
          dockerImage: '',
          status: 'ready',
          supportTier: 'experimental',
          supportReason: 'Runnable web application detected. CLUI installed it locally; repository scripts run with your user permissions.',
          repoDir,
          commitSha,
          projectType: 'web-app',
          executionMode: 'web',
          webApp,
        };
        this.saveMeta(meta);
        send('complete', 'Web application installed and ready to launch!');
        return meta;
      }

      if (!knownEntry && !stack.analyzerCommand) {
        const reason = 'CLUI could not find a runnable web application or a command-line entrypoint in this repository.';
        const meta: ProjectMeta = {
          projectId,
          owner,
          repo,
          fullName: `${owner}/${repo}`,
          description: searchResult.description,
          language: searchResult.language,
          stars: searchResult.stars,
          installedAt: new Date().toISOString(),
          dockerImage: '',
          status: 'unsupported',
          supportTier: 'unsupported',
          supportReason: reason,
          repoDir,
          commitSha,
          projectType: 'cli',
        };
        this.saveMeta(meta);
        send('complete', reason);
        return meta;
      }

      // Step 2.5: Registry check — silent, ≤2s, falls through on any failure
      send('registry', 'Checking community templates…');
      const registryHit = await this.registry.lookup(owner, repo);
      let registrySchema: UISchema | null = null;

      if (registryHit) {
        // Registry content is remote and community-maintained — treat it with
        // the same distrust as LLM output. A hit that fails structural or
        // safety validation falls through to the normal generation pipeline.
        try {
          this.schemaValidator.validate(registryHit.schema);
          const dangerous = this.schemaValidator.findDangerousWorkflowIds(registryHit.schema);
          if (dangerous.length > 0) {
            throw new Error(`dangerous shell constructs in workflow(s): ${dangerous.join(', ')}`);
          }
          registrySchema = registryHit.schema;
        } catch (err: unknown) {
          const reason = err instanceof Error ? err.message : String(err);
          send('registry', `Community template rejected (${reason}) — generating locally instead…`);
        }
      }

      if (registrySchema && registryHit) {
        // Found a pre-generated schema — skip analyze + LLM
        send('registry', 'Found community template — skipping AI generation ✓');

        const schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');
        this.writeJsonAtomic(schemaPath, registrySchema);

        // Known tools run natively; everything else still needs a Docker image.
        const native = await this.prepareNativeRuntime(knownEntry, projectId, send);
        if (!native) {
          const imageAlreadyBuilt = await this.docker.imageExists(imageTag);
          if (imageAlreadyBuilt) {
            send('building', 'Docker image already built — reusing existing image ✓');
          } else {
            send('building', 'Building Docker image (this may take a few minutes)…');
            await this.imageBuilder.buildForProject(projectId, repoDir, stack, (line) => {
              send('building', line);
            });
          }
        }

        let meta: ProjectMeta = {
          projectId,
          owner,
          repo,
          fullName: `${owner}/${repo}`,
          description: searchResult.description,
          language: searchResult.language,
          stars: searchResult.stars,
          installedAt: new Date().toISOString(),
          dockerImage: imageTag,
          status: 'ready',
          repoDir,
          schemaPath,
          commitSha,
          schemaSource: 'registry',
          analyzerCommand: native ? [native.binary] : this.buildAnalyzerCommand(stack, knownEntry),
          ...(native ? {
            executionMode: 'native' as const,
            nativeBinary: native.binary,
            nativeVersion: native.version,
          } : {}),
        };

        send('verifying', 'Running compatibility checks…');
        meta = await this.verifyAndClassify(meta, registrySchema, !!knownEntry, registryHit.fixtureTested, smoke);

        this.saveMeta(meta);
        send('complete', meta.supportTier === 'unsupported' ? 'Installed, but verification found compatibility problems.' : `Ready to use! (${meta.supportTier === 'verified' ? 'Verified' : 'Compatible'} template)`);
        return meta;
      }

      // Registry miss — run full pipeline
      // Decide: native or Docker? Known tools are native-first.
      const native = await this.prepareNativeRuntime(knownEntry, projectId, send);
      const useNative = !!native;
      const nativeBinary = native?.binary;
      const nativeVersion = native?.version;

      if (!useNative) {
        // Step 3: Build Docker image (skip if already built)
        const imageAlreadyBuilt = await this.docker.imageExists(imageTag);
        if (imageAlreadyBuilt) {
          send('building', 'Docker image already built — reusing existing image ✓');
        } else {
          send('building', 'Building Docker image (this may take a few minutes)…');
          await this.imageBuilder.buildForProject(projectId, repoDir, stack, (line) => {
            send('building', line);
          });
        }
      }

      // Step 4: Analyze CLI
      send('analyzing', 'Analyzing CLI interface…');
      let dump;
      if (useNative && nativeBinary) {
        const nativeAnalyzer = new NativeAnalyzer(this.scriptsDir);
        dump = await nativeAnalyzer.analyze(repoDir, nativeBinary);
      } else {
        const analyzer = new Analyzer(this.docker, this.scriptsDir);
        dump = await analyzer.analyze(
          repoDir,
          imageTag,
          this.buildAnalyzerCommand(stack, knownEntry),
        );
      }
      send('analyzing', `Found ${dump.arguments.length} arguments, ${dump.subcommands.length} subcommands`);

      // Step 5: Generate UI schema (only if LLM client available)
      let schemaPath: string | undefined;
      let status: ProjectStatus = 'no-schema';
      let schemaSource: ProjectMeta['schemaSource'];

      // For native mode, use 'native:{binary}' as the schema's dockerImage sentinel
      const schemaImageKey = useNative && nativeBinary ? `native:${nativeBinary}` : imageTag;

      if (llmClient) {
        send('generating', 'Generating interface with AI…');
        try {
          const { schema } = await llmClient.generateUISchema(dump, schemaImageKey, { intent: smoke.intent });
          // Hard gate before anything reaches disk (Analyzer enforces the same
          // rule for its own pipeline — this covers direct LLM clients).
          this.schemaValidator.validate(schema);
          const dangerous = this.schemaValidator.findDangerousWorkflowIds(schema);
          if (dangerous.length > 0) {
            throw new Error(`generated workflow(s) ${dangerous.join(', ')} contain powerful shell constructs`);
          }
          schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');
          this.writeJsonAtomic(schemaPath, schema);
          status = 'ready';
          schemaSource = 'llm';
          send('generating', 'Interface generated!');
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          send('generating', `AI generation failed: ${msg}. You can regenerate later.`);
        }
      } else {
        send('generating', 'Skipped UI generation (no API key). You can generate it later.');
      }

      // Step 6: Save project metadata
      let meta: ProjectMeta = {
        projectId,
        owner,
        repo,
        fullName: `${owner}/${repo}`,
        description: searchResult.description,
        language: searchResult.language,
        stars: searchResult.stars,
        installedAt: new Date().toISOString(),
        dockerImage: imageTag,
        status,
        repoDir,
        schemaPath,
        commitSha,
        schemaSource,
        analyzerCommand: useNative && nativeBinary
          ? [nativeBinary]
          : this.buildAnalyzerCommand(stack, knownEntry),
        projectType: 'cli',
        ...(useNative && nativeBinary ? {
          executionMode: 'native' as const,
          nativeBinary,
          nativeVersion,
        } : {}),
      };

      if (schemaPath) {
        const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as UISchema;
        send('verifying', 'Checking the generated workflows…');
        meta = await this.verifyAndClassify(meta, schema, !!knownEntry, false, smoke);
      } else {
        meta.supportTier = knownEntry ? 'compatible' : 'experimental';
        meta.supportReason = 'Installation is available, but workflows have not been generated or verified yet.';
      }

      this.saveMeta(meta);
      send('complete', meta.supportTier === 'unsupported' ? 'Installed, but generated workflows need attention.' : 'Ready to use!');
      return meta;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.installState.fail(projectId, msg, this.classifyInstallError(msg));
      onProgress({ projectId, stage: 'error', message: `Installation failed: ${msg}` });

      // Save failed meta so we can show the error in the library
      const failedMeta: ProjectMeta = {
        projectId,
        owner,
        repo,
        fullName: `${owner}/${repo}`,
        description: searchResult.description,
        language: searchResult.language,
        stars: searchResult.stars,
        installedAt: new Date().toISOString(),
        dockerImage: `gui-bridge-${projectId}`.toLowerCase(),
        status: 'error',
        supportTier: 'unsupported',
        supportReason: 'Installation did not complete successfully.',
        error: msg,
        repoDir: this.cloner.getProjectDir(projectId) + '/repo',
      };
      this.saveMeta(failedMeta);
      throw err;
    }
  }

  /** Generate (or regenerate) UI schema for an already-installed project. */
  async generateSchema(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.withProjectLock(projectId, () => this.doGenerateSchema(projectId, llmClient, onProgress));
  }

  private async doGenerateSchema(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    const meta = this.getMeta(projectId);
    if (!meta) throw new Error(`Project "${projectId}" not found`);

    const send = (stage: InstallProgressEvent['stage'], message: string) => {
      this.installState.update(projectId, stage, message);
      onProgress({ projectId, stage, message });
    };

    send('analyzing', 'Analyzing CLI interface…');
    let dump;
    if (meta.executionMode === 'native' && meta.nativeBinary) {
      const nativeAnalyzer = new NativeAnalyzer(this.scriptsDir);
      dump = await nativeAnalyzer.analyze(meta.repoDir, meta.nativeBinary);
    } else {
      const analyzer = new Analyzer(this.docker, this.scriptsDir);
      dump = await analyzer.analyze(meta.repoDir, meta.dockerImage, meta.analyzerCommand);
    }

    send('generating', 'Generating interface with AI…');
    const schemaImageKey = meta.executionMode === 'native' && meta.nativeBinary
      ? `native:${meta.nativeBinary}`
      : meta.dockerImage;
    let { schema } = await llmClient.generateUISchema(dump, schemaImageKey);

    // Hard gate before anything reaches disk
    this.schemaValidator.validate(schema);
    const dangerous = this.schemaValidator.findDangerousWorkflowIds(schema);
    if (dangerous.length > 0) {
      throw new Error(`Generated workflow(s) ${dangerous.join(', ')} contain powerful shell constructs.`);
    }

    const schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');
    this.writeJsonAtomic(schemaPath, schema);

    // Update meta
    let updatedMeta: ProjectMeta = {
      ...meta,
      status: 'ready',
      schemaPath,
      schemaSource: 'llm',
    };
    send('verifying', 'Checking the generated workflows…');
    const regenerated = await this.verifyClassifyAndRepair(updatedMeta, schema, !!KnownToolRegistry.lookup(projectId), false,
      { llm: llmClient, confirm: confirmIfSandboxed, send });
    updatedMeta = regenerated.meta;
    schema = regenerated.schema;
    this.saveMeta(updatedMeta);
    send('complete', 'Interface ready!');

    return schema;
  }

  listInstalled(): ProjectMeta[] {
    if (!fs.existsSync(this.projectsDir)) return [];

    const projects: ProjectMeta[] = [];
    for (const entry of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const meta = this.getMeta(entry.name);
      if (meta) projects.push(this.withLegacySupportTier(meta));
    }

    return projects.sort((a, b) => b.installedAt.localeCompare(a.installedAt));
  }

  getMeta(projectId: string): ProjectMeta | null {
    try {
      const metaPath = path.join(this.getProjectDir(projectId), 'meta.json');
      return this.withLegacySupportTier(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta);
    } catch {
      return null;
    }
  }

  getSchema(projectId: string): UISchema | null {
    const meta = this.getMeta(projectId);
    if (!meta?.schemaPath) return null;
    try {
      const schema = JSON.parse(fs.readFileSync(meta.schemaPath, 'utf8')) as UISchema;
      // Validate that file_input steps have proper {step_id} placeholders in command templates.
      // The LLM occasionally forgets the curly braces (e.g. writes /input/step_id instead of
      // /input/{step_id}), making input file substitution silently fail at runtime.
      if (!this.isSchemaValid(schema)) {
        // Invalidate so the user is prompted to regenerate
        fs.unlinkSync(meta.schemaPath);
        this.saveMeta({ ...meta, status: 'no-schema', schemaPath: undefined });
        return null;
      }
      return schema;
    } catch {
      return null;
    }
  }

  /** Replace the project's saved setup (callers validate first). */
  saveSchema(projectId: string, schema: UISchema): boolean {
    const meta = this.getMeta(projectId);
    if (!meta?.schemaPath) return false;
    this.writeJsonAtomic(meta.schemaPath, schema);
    return true;
  }

  /** Returns false if any non-multiple file_input step lacks a {step_id} in any workflow command. */
  private isSchemaValid(schema: UISchema): boolean {
    for (const workflow of schema.workflows) {
      const executionText = describeExecution(workflow);
      for (const step of workflow.steps) {
        if (step.type === 'file_input' && !step.multiple) {
          if (!executionText.includes(`{${step.id}}`)) return false;
        }
      }
    }
    return true;
  }

  async uninstall(projectId: string): Promise<void> {
    await this.withProjectLock(projectId, () => this.doUninstall(projectId));
  }

  private async doUninstall(projectId: string): Promise<void> {
    const meta = this.getMeta(projectId);
    this.webApps.stop(projectId);
    if (meta?.dockerImage) {
      await this.docker.removeImage(meta.dockerImage);
    }

    const projectDir = this.getProjectDir(projectId);
    if (fs.existsSync(projectDir)) {
      // Use the cloner's forceRemove (shell rm -rf) instead of fs.rmSync, which can
      // throw ENOTEMPTY on macOS when Spotlight/fsevents holds a handle in .git/hooks.
      await this.cloner.forceRemove(projectDir);
    }
  }

  openFolder(projectId: string): string | null {
    const meta = this.getMeta(projectId);
    return meta ? this.getProjectDir(projectId) : null;
  }

  async launch(projectId: string): Promise<string> {
    const meta = this.getMeta(projectId);
    if (!meta) throw new Error(`Project "${projectId}" not found.`);
    if (meta.projectType !== 'web-app' || !meta.webApp) {
      throw new Error(`${meta.fullName} is not a launchable web application.`);
    }
    return this.webApps.launch(projectId, meta.repoDir, meta.webApp);
  }

  stopWebApp(projectId: string): void {
    this.webApps.stop(projectId);
  }

  cancelInstallation(projectId: string): boolean {
    if (this.webApps.cancelInstall(projectId)) return true;
    if (this.pythonTools.cancel(projectId)) return true;
    if (this.nodeTools.cancel(projectId)) return true;
    if (this.managedTools.cancel(projectId)) return true;
    return this.nativeInstall.cancel(projectId);
  }

  stopAllWebApps(): void {
    this.webApps.stopAll();
  }

  /** Check whether the upstream repo has new commits since the last install. */
  async checkForUpdates(projectId: string): Promise<{ hasUpdate: boolean; behindBy: number; checked: boolean }> {
    const meta = this.getMeta(projectId);
    if (!meta?.repoDir) return { hasUpdate: false, behindBy: 0, checked: false };

    try {
      await execFileAsync('git', ['fetch', 'origin', '--quiet'], { cwd: meta.repoDir, timeout: 60_000 });
      const { stdout } = await execFileAsync(
        'git',
        ['rev-list', 'HEAD..origin/HEAD', '--count'],
        { cwd: meta.repoDir, timeout: 15_000 },
      );
      const behindBy = parseInt(stdout.trim(), 10) || 0;
      return { hasUpdate: behindBy > 0, behindBy, checked: true };
    } catch {
      // Distinguish "checked, up to date" from "could not check" so the UI
      // never tells the user they are current when the check itself failed.
      return { hasUpdate: false, behindBy: 0, checked: false };
    }
  }

  /** Pull latest commits, rebuild Docker image, regenerate schema. */
  async applyUpdate(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.withProjectLock(projectId, () => this.doApplyUpdate(projectId, llmClient, onProgress));
  }

  private async doApplyUpdate(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    const meta = this.getMeta(projectId);
    if (!meta) throw new Error(`Project "${projectId}" not found`);

    const send = (stage: InstallProgressEvent['stage'], message: string) => {
      this.installState.update(projectId, stage, message);
      onProgress({ projectId, stage, message });
    };

    send('cloning', 'Pulling latest changes…');
    await execFileAsync('git', ['pull', 'origin', '--ff-only'], { cwd: meta.repoDir, timeout: 60_000 });

    const stack = StackDetector.detect(meta.repoDir);
    const knownEntry = KnownToolRegistry.lookup(projectId);
    const analyzerCommand = meta.executionMode === 'native' && meta.nativeBinary
      ? [meta.nativeBinary]
      : this.buildAnalyzerCommand(stack, knownEntry);

    if (meta.executionMode !== 'native') {
      send('building', 'Rebuilding Docker image…');
      await this.docker.removeImage(meta.dockerImage).catch(() => {});
      await this.imageBuilder.buildForProject(projectId, meta.repoDir, stack, (line) => {
        send('building', line);
      });
    }

    send('analyzing', 'Re-analyzing CLI interface…');
    let dump;
    if (meta.executionMode === 'native' && meta.nativeBinary) {
      const nativeAnalyzer = new NativeAnalyzer(this.scriptsDir);
      dump = await nativeAnalyzer.analyze(meta.repoDir, meta.nativeBinary);
    } else {
      const analyzer = new Analyzer(this.docker, this.scriptsDir);
      dump = await analyzer.analyze(meta.repoDir, meta.dockerImage, analyzerCommand);
    }

    send('generating', 'Regenerating interface with AI…');
    const schemaImageKey = meta.executionMode === 'native' && meta.nativeBinary
      ? `native:${meta.nativeBinary}`
      : meta.dockerImage;
    let { schema } = await llmClient.generateUISchema(dump, schemaImageKey);

    // Hard gate + verify BEFORE any write: if generation or verification fails,
    // the previous schema stays on disk and meta still describes it.
    this.schemaValidator.validate(schema);
    const dangerous = this.schemaValidator.findDangerousWorkflowIds(schema);
    if (dangerous.length > 0) {
      throw new Error(`Regenerated workflow(s) ${dangerous.join(', ')} contain powerful shell constructs.`);
    }

    let updatedMeta: ProjectMeta = {
      ...meta,
      status: 'ready',
      schemaPath: meta.schemaPath,
      schemaSource: 'llm',
      analyzerCommand,
      installedAt: new Date().toISOString(),
    };
    send('verifying', 'Re-checking compatibility after the update…');
    const updated = await this.verifyClassifyAndRepair(updatedMeta, schema, !!knownEntry, false,
      { llm: llmClient, confirm: confirmIfSandboxed, send });
    updatedMeta = updated.meta;
    schema = updated.schema;

    const schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');
    this.writeJsonAtomic(schemaPath, schema);
    updatedMeta = { ...updatedMeta, schemaPath };
    this.saveMeta(updatedMeta);
    send('complete', updatedMeta.supportTier === 'unsupported' ? 'Updated, but compatibility checks need attention.' : 'Updated!');

    return schema;
  }

  /**
   * How CLUI can install this tool by itself on this machine: a pinned binary
   * download, a Python package through the bundled uv, or an npm package
   * through the bundled Node.js. Null when none applies.
   */
  private managedInstallFor(projectKey: string): ((key: string, onLog: (message: string) => void) => Promise<string>) | null {
    const binary = findManagedTool(projectKey);
    if (binary && this.managedTools.canInstall(binary)) {
      return (key, onLog) => this.managedTools.install(binary, key, onLog);
    }
    const python = findManagedPythonTool(projectKey);
    if (python && this.pythonTools.canInstall()) {
      return (key, onLog) => this.pythonTools.install(python, key, onLog);
    }
    const node = findManagedNodeTool(projectKey);
    if (node && this.nodeTools.canInstall()) {
      return (key, onLog) => this.nodeTools.install(node, key, onLog);
    }
    return null;
  }

  /**
   * Native-first runtime setup for known tools. Returns the verified binary,
   * or null when the project should use Docker instead.
   */
  private async prepareNativeRuntime(
    knownEntry: KnownToolEntry | null | undefined,
    projectId: string,
    send: (stage: InstallProgressEvent['stage'], message: string) => void,
  ): Promise<{ binary: string; version: string } | null> {
    if (!knownEntry) return null;

    send('installing', `Checking if ${knownEntry.binary} is already installed…`);
    const alreadyInstalled = await this.nativeInstall.isInstalled(knownEntry.binary, knownEntry.verifyArgs);
    const download = alreadyInstalled.installed ? null : this.managedInstallFor(knownEntry.projectKey);
    const canDownload = !!download;
    const pm = alreadyInstalled.installed ? null : await this.nativeInstall.pickPackageManager(knownEntry.install);
    const hasNativeRoute = alreadyInstalled.installed || canDownload || !!pm;
    const mode = chooseInstallMode({
      knownTool: true,
      binaryInstalled: alreadyInstalled.installed,
      managedDownloadAvailable: canDownload,
      packageManagerAvailable: !!pm,
      // Only probe Docker when it is actually the fallback.
      dockerAvailable: hasNativeRoute ? false : (await this.docker.checkHealth()).ok,
    });

    if (mode === 'docker') return null;
    if (mode === null) {
      throw new Error(
        `Cannot install ${knownEntry.binary}: CLUI has no download for it on this computer and found no supported package manager. ` +
        `Install Homebrew (macOS) or Docker Desktop and try again.`,
      );
    }

    if (alreadyInstalled.installed) {
      send('installing', `${knownEntry.binary} already installed (${alreadyInstalled.version ?? 'ok'}) ✓`);
    } else {
      let installed = false;
      if (download) {
        // Order: CLUI's own pinned download first, then a package manager.
        try {
          await download(projectId, (message) => send('installing', message));
          installed = true;
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          // A cancel must stop the install, not continue into another route.
          if (/cancel/i.test(message) || !pm) throw new Error(`Could not download ${knownEntry.binary}: ${message}`);
          send('installing', `Download failed (${message}) — trying ${pm} instead…`);
        }
      }
      if (!installed) {
        send('installing', `Installing ${knownEntry.binary} via ${pm}…`);
        const result = await this.nativeInstall.install(
          knownEntry,
          (_stream, line) => send('installing', line),
          projectId,
        );
        if (!result.ok) {
          throw new Error(`Installation failed: ${result.error}`);
        }
      }
    }

    const verified = await this.nativeInstall.verify(knownEntry);
    if (!verified) {
      throw new Error(`Could not verify ${knownEntry.binary} after install. Please check your installation.`);
    }
    send('installing', `${knownEntry.binary} ${verified} ready ✓`);
    return { binary: knownEntry.binary, version: verified };
  }

  private saveMeta(meta: ProjectMeta): void {
    this.writeJsonAtomic(path.join(this.getProjectDir(meta.projectId), 'meta.json'), meta);
  }

  private async verifyAndClassify(meta: ProjectMeta, schema: UISchema, knownTool: boolean, fixtureAttested = false, smoke?: SmokeContext): Promise<ProjectMeta> {
    return (await this.verifyClassifyAndRepair(meta, schema, knownTool, fixtureAttested, smoke)).meta;
  }

  /** Like verifyAndClassify, and also returns the setup as it stands after hiding and repairs. */
  private async verifyClassifyAndRepair(meta: ProjectMeta, schema: UISchema, knownTool: boolean, fixtureAttested = false, smoke?: SmokeContext): Promise<{ meta: ProjectMeta; schema: UISchema }> {
    const executor = await this.executorRouter.forProject(meta);
    let current = schema;
    let verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested);
    const extraChecks: VerificationCheck[] = [];
    // One broken generated job must not block the tool's working ones: hide
    // the jobs that failed their checks and keep the rest.
    const failedIds = verification.checks
      .filter((check) => check.id.startsWith('workflow:') && check.status === 'failed')
      .map((check) => check.id.slice('workflow:'.length));
    if (verification.executableReady && failedIds.length > 0 && verification.runnableWorkflowCount > 0 && meta.schemaPath) {
      current = { ...current, workflows: current.workflows.filter((workflow) => !failedIds.includes(workflow.id)) };
      this.writeJsonAtomic(meta.schemaPath, current);
      verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested);
      extraChecks.push({
        id: 'hidden-workflows', label: 'Jobs hidden because they failed checks', status: 'skipped', detail: failedIds.join(', '),
      });
    }

    // Try each remaining job once on a sample input, repairing what fails.
    if (smoke && verification.executableReady && current.workflows.length > 0 && meta.schemaPath) {
      const outcome = await this.runSmokeTests(current, executor, smoke);
      if (outcome) {
        current = outcome.schema;
        const failed = outcome.results.filter((r) => r.status === 'failed').map((r) => r.workflowId);
        const survivors = outcome.results.filter((r) => r.status !== 'failed').length;
        // Hide failing jobs only while something else still works.
        const hidden = survivors > 0 ? failed : [];
        if (hidden.length > 0) current = { ...current, workflows: current.workflows.filter((w) => !hidden.includes(w.id)) };
        if (hidden.length > 0 || outcome.repairedIds.length > 0) {
          this.writeJsonAtomic(meta.schemaPath, current);
          verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested);
        }
        for (const result of outcome.results) {
          extraChecks.push({
            id: `smoke:${result.workflowId}`, label: result.name,
            status: result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'skipped',
            detail: result.status === 'passed'
              ? (result.repaired ? `${result.detail} CLUI fixed it first.` : result.detail)
              : result.status === 'failed' ? `Failed on a sample file. ${result.detail}`.trim() : `Not tested. ${result.detail}`,
          });
        }
        if (hidden.length > 0) {
          extraChecks.push({ id: 'hidden-after-test', label: 'Jobs hidden because they failed a test', status: 'skipped', detail: hidden.join(', ') });
        }
      }
    }
    verification.checks.push(...extraChecks);
    const support = this.verifier.assignTier(meta, verification, knownTool);
    return {
      schema: current,
      meta: {
        ...meta,
        status: support.tier === 'unsupported' ? 'unsupported' : meta.status,
        supportTier: support.tier,
        supportReason: support.reason,
        verification,
      },
    };
  }

  private async runSmokeTests(schema: UISchema, executor: IExecutor, smoke: SmokeContext) {
    if (!smoke.confirm) return null;
    const maybeRaw = smoke.llm as (ILLMClient & Partial<RawCompletionClient>) | null;
    const llm = maybeRaw && typeof maybeRaw.rawComplete === 'function' ? (maybeRaw as RawCompletionClient) : null;
    try {
      return await new SmokeTester({
        executor, llm, intent: smoke.intent,
        sampleExtensions, writeSampleFile,
        confirm: smoke.confirm,
        onProgress: (message) => smoke.send('verifying', message),
      }).test(schema);
    } catch {
      // Testing is a bonus: a problem in the tester must never fail the install.
      return null;
    }
  }

  private classifyInstallError(message: string): 'network' | 'runtime' | 'analysis' | 'generation' | 'filesystem' | 'unknown' {
    const value = message.toLowerCase();
    if (/network|fetch|clone|github|timeout|enotfound/.test(value)) return 'network';
    if (/docker|homebrew|pip|npm|cargo|install/.test(value)) return 'runtime';
    if (/analy|help|entrypoint/.test(value)) return 'analysis';
    if (/schema|ai|model|api key|generat/.test(value)) return 'generation';
    if (/enoent|eacces|permission|disk|filesystem/.test(value)) return 'filesystem';
    return 'unknown';
  }

  private withLegacySupportTier(meta: ProjectMeta): ProjectMeta {
    if (meta.supportTier) return meta;
    return {
      ...meta,
      supportTier: meta.schemaSource === 'registry' ? 'compatible' : 'experimental',
      supportReason: meta.schemaSource === 'registry'
        ? 'Curated community template installed before fixture attestations were introduced.'
        : 'Installed before compatibility reports were introduced; re-generate or update to verify.',
    };
  }

  private getProjectDir(projectId: string): string {
    const root = path.resolve(this.projectsDir);
    const resolved = path.resolve(root, projectId);
    if (resolved !== root && resolved.startsWith(root + path.sep)) {
      return resolved;
    }
    throw new Error('Invalid project id.');
  }

  private buildAnalyzerCommand(
    stack: ReturnType<typeof StackDetector.detect>,
    knownEntry: KnownToolEntry | null,
  ): string[] | undefined {
    if (knownEntry) {
      return [knownEntry.binary];
    }
    return stack.analyzerCommand;
  }
}
