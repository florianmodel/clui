import { unsupportedInput } from '@gui-bridge/shared';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { isDeepStrictEqual, promisify } from 'util';
import type {
  ProjectMeta,
  ProjectStatus,
  InstallProgressEvent,
  SearchResult,
  UISchema,
  VerificationCheck,
} from '@gui-bridge/shared';
import type { IExecutor } from '../executor/IExecutor.js';
import { catalogSchema, parseGitHubRepositoryInput, executionProblems } from '@gui-bridge/shared';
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
import { SchemaValidator, UnsupportedTaskError } from '../analyzer/SchemaValidator.js';
import { sanitizeIntent } from '../analyzer/prompts/generate-schema.js';
import type { RawCompletionClient } from '../analyzer/WorkflowRepair.js';
import { SmokeTester, type SmokeConsent } from './SmokeTester.js';
import { sandboxAvailable } from '../executor/sandbox-profile.js';
import { sampleExtensions, writeSampleFile } from './SampleFiles.js';
import { WebAppDetector, WebAppRuntime } from '../web/index.js';
import { ProjectRollbackError, publishProjectFiles } from './project-publication.js';
import { pinNetworkToStored } from './FixedJob.js';

const execFileAsync = promisify(execFile);
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;

export interface ProjectManagerOptions {
  /**
   * Invoked before a detected web application's repository scripts (npm
   * install/setup) run on the host. Returning false aborts the installation.
   */
  confirmWebAppScripts?: (info: { repo: string; scripts: string[] }) => Promise<boolean>;
  canAutoRepair?: () => boolean;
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
  signal?: AbortSignal;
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
  private readonly launchedWebApps = new Map<string, string>();
  private schemaValidator = new SchemaValidator();
  private readonly confirmWebAppScripts?: ProjectManagerOptions['confirmWebAppScripts'];
  private readonly canAutoRepair?: ProjectManagerOptions['canAutoRepair'];
  private readonly metadataCache = new Map<string, ProjectMeta>();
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
    this.canAutoRepair = options?.canAutoRepair;
  }

  /**
   * Run an operation while holding the per-project lock. Operations for the
   * same project are serialized, so a concurrent install cannot corrupt a
   * clone mid-flight and remove/update cannot race an active install.
   */
  private readonly installControllers = new Map<string, AbortController>();
  private readonly generationControllers = new Map<string, Set<AbortController>>();

  private async withCancelableProjectOperation<T>(projectId: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const controllers = this.generationControllers.get(projectId) ?? new Set<AbortController>();
    controllers.add(controller);
    this.generationControllers.set(projectId, controllers);
    try {
      return await this.withProjectLock(projectId, () => {
        controller.signal.throwIfAborted();
        return operation(controller.signal);
      });
    } finally {
      controllers.delete(controller);
      if (!controllers.size) this.generationControllers.delete(projectId);
    }
  }
  private readonly installsInFlight = new Map<string, { task?: string; result: Promise<ProjectMeta> }>();

  private async withProjectLock<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const projectDir = this.getProjectDir(projectId);
    const previous = this.projectLocks.get(projectDir) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const current = previous.catch(() => {}).then(() => held);
    this.projectLocks.set(projectDir, current);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      void current.catch(() => {}).then(() => {
        if (this.projectLocks.get(projectDir) === current) this.projectLocks.delete(projectDir);
      });
    }
  }

  /** Hold the project stable while a schema run resolves and executes. */
  async withProjectLease<T>(projectId: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (!signal) return this.withProjectLock(projectId, operation);
    // A canceled waiter can leave immediately. Its queued turn still releases
    // in order, and cannot start executing after the previous owner exits.
    const queued = this.withProjectLock(projectId, async () => {
      signal.throwIfAborted();
      signal.removeEventListener('abort', onAbort);
      return operation();
    });
    let onAbort: () => void;
    const canceled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([queued, canceled]); }
    finally { signal.removeEventListener('abort', onAbort!); }
  }

  /** Write JSON via temp file + rename so crashes never leave truncated files. */
  private writeJsonAtomic(filePath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = filePath + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
    } finally { fs.rmSync(tmpPath, { force: true }); }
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
    const task = sanitizeIntent(extras?.intent);
    if (inFlight && !this.installControllers.get(projectId)?.signal.aborted) {
      if (inFlight.task !== task) throw new Error('Another job is being set up for this tool. Try again when setup finishes.');
      return inFlight.result;
    }
    const controller = new AbortController();
    this.installControllers.set(projectId, controller);
    const run = this.withProjectLock(projectId, () =>
      this.doInstall(owner, repo, projectId, searchResult, llmClient, onProgress, controller.signal, extras),
    ).finally(() => {
      if (this.installControllers.get(projectId) === controller) {
        this.installControllers.delete(projectId);
        this.installsInFlight.delete(projectId);
      }
    });
    this.installsInFlight.set(projectId, { task, result: run });
    return run;
  }

  private async doInstall(
    owner: string,
    repo: string,
    projectId: string,
    searchResult: SearchResult,
    llmClient: ILLMClient | null,
    onProgress: (event: InstallProgressEvent) => void,
    signal: AbortSignal,
    extras?: InstallExtras,
  ): Promise<ProjectMeta> {
    const imageTag = `gui-bridge-${projectId.toLowerCase()}:${randomUUID()}`;
    const knownEntry = KnownToolRegistry.lookup(projectId);

    const send = (
      stage: InstallProgressEvent['stage'],
      message: string,
      needsAttention = false,
    ) => {
      try { this.installState.update(projectId, stage, message); } catch { /* Progress is advisory. */ }
      try { onProgress({ projectId, stage, message, ...(needsAttention ? { needsAttention } : {}) }); } catch { /* Window closed. */ }
    };
    const smoke: SmokeContext = { signal, llm: llmClient, intent: sanitizeIntent(extras?.intent), confirm: extras?.confirmSmokeTest ?? confirmIfSandboxed, send };
    const projectDir = this.getProjectDir(projectId);
    fs.mkdirSync(projectDir, { recursive: true });
    const stagingDir = fs.mkdtempSync(path.join(projectDir, '.install-'));
    const previous = this.getMeta(projectId);
    let builtImage = false;
    let published = false;
    let keepStagingDir = false;

    try {
      signal.throwIfAborted();
      // A repository name is not a task. Only a complete request match can
      // choose a specific job. Never substitute a registry's first job.
      const explicit = smoke.intent && parseGitHubRepositoryInput(smoke.intent);
      const task = explicit && explicit.owner.toLowerCase() === owner.toLowerCase() &&
        explicit.repo.toLowerCase() === repo.toLowerCase() ? undefined : smoke.intent;
      const bundled = knownEntry ? catalogSchema(projectId, task) : null;
      let repoDir: string;
      let commitSha: string | undefined;
      if (bundled) {
        this.schemaValidator.validateForStorage(bundled);
        repoDir = path.join(stagingDir, 'repo');
        fs.mkdirSync(repoDir);
        // The bundled jobs use a known native recipe or its main-owned
        // Dockerfile. Neither needs a checkout, registry, nor model request.
        send('detecting', 'Using bundled jobs.');
      } else {
        send('cloning', `Cloning ${owner}/${repo}…`);
        ({ repoDir, commitSha } = await this.cloner.clone(owner, repo, (msg) => send('cloning', msg), signal, stagingDir));
      }

      signal.throwIfAborted();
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
          signal.throwIfAborted();
          if (!approved) {
            throw new Error('Installation canceled — repository scripts were not approved.');
          }
        }
        send('installing', 'Preparing the local web application…');
        signal.throwIfAborted();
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
        signal.throwIfAborted();
        this.publishInstallation(stagingDir, meta);
        published = true;
        send('complete', 'Web application installed and ready to launch!');
        return this.getMeta(projectId)!;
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
        signal.throwIfAborted();
        this.publishInstallation(stagingDir, meta);
        published = true;
        send('complete', reason, true);
        return this.getMeta(projectId)!;
      }

      // Step 2.5: Registry check — silent, ≤2s, falls through on any failure
      if (!bundled && !task) send('registry', 'Checking community templates…');
      const hit = bundled || task ? null : await this.registry.lookup(owner, repo, signal);
      const registryHit = hit && commitSha && hit.commitSha === commitSha ? hit : null;
      signal.throwIfAborted();
      let registrySchema: UISchema | null = bundled;

      if (registryHit) {
        // Registry content is remote and community-maintained — treat it with
        // the same distrust as LLM output. A hit that fails structural or
        // safety validation falls through to the normal generation pipeline.
        try {
          this.schemaValidator.validateForStorage(registryHit.schema);
          registrySchema = registryHit.schema;
        } catch (err: unknown) {
          const reason = err instanceof Error ? err.message : String(err);
          send('registry', `Community template rejected (${reason}) — generating locally instead…`);
        }
      }

      if (registrySchema) {
        // Found a pre-generated schema — skip analyze + LLM
        if (!bundled) send('registry', 'Found a matching community template.');

        const schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');

        // Known tools run natively; everything else still needs a Docker image.
        const native = await this.prepareNativeRuntime(knownEntry, projectId, send, signal);
        signal.throwIfAborted();
        if (!native) {
          const imageAlreadyBuilt = await this.checkDockerImage(imageTag, signal);
          signal.throwIfAborted();
          if (imageAlreadyBuilt) {
            send('building', 'Docker image already built — reusing existing image ✓');
          } else {
            send('building', 'Building Docker image (this may take a few minutes)…');
            builtImage = true;
            await this.imageBuilder.buildForProject(projectId, repoDir, stack, (line) => {
              send('building', line);
            }, imageTag, signal);
          }
        }

        signal.throwIfAborted();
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
          schemaSource: bundled ? 'catalog' : 'registry',
          projectType: 'cli',
          analyzerCommand: native ? [native.binary] : this.buildAnalyzerCommand(stack, knownEntry),
          ...(native ? {
            executionMode: 'native' as const,
            nativeBinary: native.binary,
            nativeVersion: native.version,
          } : {}),
        };

        send('verifying', 'Running compatibility checks…');
        registrySchema = { ...registrySchema, projectId, dockerImage: native ? 'native:' + native.binary : imageTag };
        if (native) meta.dockerImage = '';
        const verified = await this.verifyClassifyAndRepair(meta, registrySchema, !!knownEntry,
          !!registryHit?.fixtureTested && !native, bundled ? { ...smoke, intent: task, llm: null } : smoke);
        meta = verified.meta;
        if (task && bundled && verified.schema.workflows[0]?.id !== bundled.workflows[0].id) {
          throw new Error('The requested job did not pass its sample test.');
        }

        signal.throwIfAborted();
        this.publishInstallation(stagingDir, meta, verified.schema);
        published = true;
        send('complete', meta.supportTier === 'unsupported' ? 'Installed, but verification found compatibility problems.' : `Ready to use! (${meta.supportTier === 'verified' ? 'Verified' : 'Compatible'} template)`, meta.status === 'unsupported');
        return this.getMeta(projectId)!;
      }

      // Registry miss — run full pipeline
      // Decide: native or Docker? Known tools are native-first.
      const native = await this.prepareNativeRuntime(knownEntry, projectId, send, signal);
      signal.throwIfAborted();
      const useNative = !!native;
      const nativeBinary = native?.binary;
      const nativeVersion = native?.version;

      if (!useNative) {
        // Step 3: Build Docker image (skip if already built)
        const imageAlreadyBuilt = await this.checkDockerImage(imageTag, signal);
        signal.throwIfAborted();
        if (imageAlreadyBuilt) {
          send('building', 'Docker image already built — reusing existing image ✓');
        } else {
          send('building', 'Building Docker image (this may take a few minutes)…');
          builtImage = true;
          await this.imageBuilder.buildForProject(projectId, repoDir, stack, (line) => {
            send('building', line);
          }, imageTag, signal);
        }
      }

      signal.throwIfAborted();
      // Step 4: Analyze CLI
      send('analyzing', 'Analyzing CLI interface…');
      let dump;
      if (useNative && nativeBinary) {
        const nativeAnalyzer = new NativeAnalyzer(this.scriptsDir);
        dump = await nativeAnalyzer.analyze(repoDir, nativeBinary, signal);
      } else {
        const analyzer = new Analyzer(this.docker, this.scriptsDir);
        dump = await analyzer.analyze(
          repoDir,
          imageTag,
          this.buildAnalyzerCommand(stack, knownEntry),
          signal,
        );
      }
      signal.throwIfAborted();
      send('analyzing', `Found ${dump.arguments.length} arguments, ${dump.subcommands.length} subcommands`);

      // Step 5: Generate UI schema (only if LLM client available)
      let generated: UISchema | undefined;
      let schemaPath: string | undefined;
      let status: ProjectStatus = 'no-schema';
      let schemaSource: ProjectMeta['schemaSource'];

      // For native mode, use 'native:{binary}' as the schema's dockerImage sentinel
      const schemaImageKey = useNative && nativeBinary ? `native:${nativeBinary}` : imageTag;

      if (llmClient) {
        send('generating', 'Generating interface with AI…');
        try {
          const { schema } = await llmClient.generateUISchema(dump, schemaImageKey, { intent: smoke.intent }, signal);
          signal.throwIfAborted();
          // Hard gate before anything reaches disk (Analyzer enforces the same
          // rule for its own pipeline — this covers direct LLM clients).
          this.schemaValidator.validate(schema);
          const dangerous = this.schemaValidator.findDangerousWorkflowIds(schema);
          if (dangerous.length > 0) {
            throw new Error(`generated workflow(s) ${dangerous.join(', ')} contain powerful shell constructs`);
          }
          schemaPath = path.join(this.getProjectDir(projectId), 'schema.json');
          generated = { ...schema, projectId, dockerImage: schemaImageKey };
          status = 'ready';
          schemaSource = 'llm';
          send('generating', 'Interface generated!');
        } catch (err: unknown) {
          signal.throwIfAborted();
          const msg = err instanceof Error ? err.message : String(err);
          if (err instanceof UnsupportedTaskError) status = 'unsupported';
          send('generating', `AI generation failed: ${msg}. You can regenerate later.`);
        }
      } else {
        send('generating', 'Skipped UI generation (no API key). You can generate it later.');
      }

      // Step 6: Save project metadata
      signal.throwIfAborted();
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

      let verifiedSchema: UISchema | undefined;
      if (generated) {
        send('verifying', 'Checking the generated workflows…');
        const verified = await this.verifyClassifyAndRepair(meta, generated, !!knownEntry, false, smoke);
        meta = verified.meta;
        verifiedSchema = verified.schema;
      } else if (status === 'unsupported') {
        meta.supportTier = 'unsupported';
        meta.supportReason = 'No workflow for the requested task.';
      } else {
        meta.supportTier = 'experimental';
        meta.supportReason = 'Installation is available, but workflows have not been generated or verified yet.';
      }

      signal.throwIfAborted();
      this.publishInstallation(stagingDir, meta, verifiedSchema);
      published = true;
      send('complete', meta.status === 'ready' ? 'Ready to use!' : meta.supportReason ?? 'Setup is incomplete.', meta.status !== 'ready');
      return this.getMeta(projectId)!;
    } catch (err: unknown) {
      if (signal.aborted) {
        const cancellation = new Error('Installation canceled.');
        send('error', cancellation.message);
        throw cancellation;
      }
      keepStagingDir = err instanceof ProjectRollbackError;
      const msg = err instanceof Error ? err.message : String(err);
      try { this.installState.fail(projectId, msg, this.classifyInstallError(msg)); } catch { /* Progress is advisory. */ }
      send('error', `Installation failed: ${msg}`);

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
      if (!previous) this.saveMeta(failedMeta);
      throw err;
    } finally {
      if (!published && builtImage) await this.docker.removeImage(imageTag).catch(() => {});
      if (!keepStagingDir) await this.removeStagingDir(stagingDir);
    }
  }

  /** Generate (or regenerate) UI schema for an already-installed project. */
  async generateSchema(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.withCancelableProjectOperation(projectId, (signal) => this.doGenerateSchema(projectId, llmClient, onProgress, signal));
  }

  private async doGenerateSchema(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<UISchema> {
    const meta = this.getMeta(projectId);
    if (!meta) throw new Error(`Project "${projectId}" not found`);

    const send = this.reportProgress(projectId, onProgress);
    try {
      signal?.throwIfAborted();
      const updated = await this.generateVerifiedSchema(meta, llmClient, send, signal);
      signal?.throwIfAborted();
      await this.publishVerifiedSchema(updated.meta, updated.schema);
      send('complete', 'Interface ready!');
      return updated.schema;
    } catch (error) {
      send('error', error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async generateVerifiedSchema(
    meta: ProjectMeta,
    llmClient: ILLMClient,
    send: SmokeContext['send'],
    signal?: AbortSignal,
  ): Promise<{ meta: ProjectMeta; schema: UISchema }> {
    const nativeBinary = meta.executionMode === 'docker' ? undefined : meta.nativeBinary;
    send('analyzing', 'Analyzing CLI interface…');
    const dump = nativeBinary
      ? await new NativeAnalyzer(this.scriptsDir).analyze(meta.repoDir, nativeBinary, signal)
      : await new Analyzer(this.docker, this.scriptsDir).analyze(meta.repoDir, meta.dockerImage, meta.analyzerCommand, signal);

    send('generating', 'Generating interface with AI…');
    const schemaImageKey = nativeBinary ? `native:${nativeBinary}` : meta.dockerImage;
    const { schema } = await llmClient.generateUISchema(dump, schemaImageKey, undefined, signal);

    this.schemaValidator.validate(schema);
    const dangerous = this.schemaValidator.findDangerousWorkflowIds(schema);
    if (dangerous.length > 0) {
      throw new Error(`Generated workflow(s) ${dangerous.join(', ')} contain powerful shell constructs.`);
    }

    send('verifying', 'Checking the generated workflows…');
    const candidate = await this.verifyClassifyAndRepair(
      { ...meta, status: 'ready', schemaSource: 'llm', error: undefined },
      { ...schema, projectId: meta.projectId, dockerImage: schemaImageKey }, !!KnownToolRegistry.lookup(meta.projectId), false,
      { llm: llmClient, confirm: confirmIfSandboxed, send, signal },
    );
    const failedTests = candidate.meta.verification?.checks.some((check) =>
      check.id.startsWith('smoke:') && check.status === 'failed' &&
      candidate.schema.workflows.some((workflow) => check.id === `smoke:${workflow.id}`),
    );
    if (candidate.meta.status === 'unsupported' || failedTests || !this.isSchemaValid(candidate.schema)) {
      throw new Error('The generated workflows failed compatibility checks.');
    }
    return candidate;
  }

  listInstalled(): ProjectMeta[] {
    if (!fs.existsSync(this.projectsDir)) return [];

    const projects: ProjectMeta[] = [];
    for (const entry of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const meta = this.getMeta(entry.name);
      if (meta) projects.push(meta);
    }

    return projects.sort((a, b) => b.installedAt.localeCompare(a.installedAt));
  }

  getMeta(projectId: string): ProjectMeta | null {
    try {
      const metaPath = path.join(this.getProjectDir(projectId), 'meta.json');
      let meta = this.metadataCache.get(metaPath);
      if (!meta) {
        meta = this.withLegacySupportTier(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta);
        this.metadataCache.set(metaPath, meta);
      }
      const copy = structuredClone(meta);
      if (this.readRollbackBackup(projectId, path.join(this.getProjectDir(projectId), '.previous'))) copy.canRollback = true;
      else delete copy.canRollback;
      return copy;
    } catch {
      return null;
    }
  }

  getSchema(projectId: string): UISchema | null {
    const meta = this.getMeta(projectId);
    if (!meta?.schemaPath) return null;
    try {
      const schema = JSON.parse(fs.readFileSync(meta.schemaPath, 'utf8')) as UISchema;
      // Reading a broken or legacy setup must never erase the user's jobs.
      if (!this.isSchemaValid(schema)) return null;
      return schema;
    } catch {
      return null;
    }
  }

  /** Save a response from an async edit only if its input is still installed. */
  async saveEditedSchema(meta: ProjectMeta, original: UISchema, edited: UISchema): Promise<UISchema> {
    return this.withProjectLock(meta.projectId, async () => {
      if (!isDeepStrictEqual(this.getMeta(meta.projectId), meta) ||
          !isDeepStrictEqual(this.getSchema(meta.projectId), original)) {
        throw new Error('The saved setup changed. Reopen the project and try again.');
      }

      const schema = pinNetworkToStored({ ...edited, projectId: meta.projectId, dockerImage: original.dockerImage }, original);
      this.schemaValidator.validateForStorage(schema);
      const pinned = pinNetworkToStored(original, original);
      const changed = schema.workflows.filter(w => !pinned.workflows.some(old => old.id === w.id && isDeepStrictEqual(old, w)));
      if (changed.length) {
        const executor = await this.executorRouter.forProject(meta);
        const tested = await this.runSmokeTests({ ...schema, workflows: changed }, executor, {
          llm: null, confirm: confirmIfSandboxed, send: () => {},
        });
        if (tested?.results.some(result => result.status === 'failed')) {
          throw new Error('The edited job failed its sample test. Your previous setup was kept.');
        }
      }
      // A fixture for the previous command cannot attest to an edit.
      await this.publishVerifiedSchema({
        ...meta, schemaSource: 'llm', supportTier: 'experimental',
        supportReason: 'Edited locally. The previous fixture no longer applies.', verification: undefined,
      }, schema);
      return schema;
    });
  }

  private isSchemaValid(schema: UISchema): boolean {
    try {
      this.schemaValidator.validate(structuredClone(schema));
      return schema.workflows.every(workflow => !executionProblems(workflow).length);
    } catch { return false; }
  }

  async uninstall(projectId: string): Promise<void> {
    await this.withProjectLock(projectId, () => this.doUninstall(projectId));
  }

  private async doUninstall(projectId: string): Promise<void> {
    const meta = this.getMeta(projectId);
    this.webApps.stop(projectId);
    if (meta?.executionMode !== 'native' && this.ownedImageTag(projectId, meta?.dockerImage)) {
      await this.docker.removeImage(meta!.dockerImage);
    }
    const previous = this.readRollbackBackup(projectId, path.join(this.getProjectDir(projectId), '.previous'))?.meta;
    if (previous && previous.executionMode !== 'native' && previous.dockerImage !== meta?.dockerImage &&
        this.ownedImageTag(projectId, previous.dockerImage)) {
      await this.docker.removeImage(previous.dockerImage);
    }

    const projectDir = this.getProjectDir(projectId);
    if (fs.existsSync(projectDir)) {
      // Use the cloner's forceRemove (shell rm -rf) instead of fs.rmSync, which can
      // throw ENOTEMPTY on macOS when Spotlight/fsevents holds a handle in .git/hooks.
      await this.cloner.forceRemove(projectDir);
    }
    this.metadataCache.delete(path.join(projectDir, 'meta.json'));
  }

  openFolder(projectId: string): string | null {
    const meta = this.getMeta(projectId);
    return meta ? this.getProjectDir(projectId) : null;
  }

  async launch(projectId: string): Promise<string> {
    return this.withProjectLock(projectId, async () => {
      const meta = this.getMeta(projectId);
      if (!meta) throw new Error(`Project "${projectId}" not found.`);
      if (meta.projectType !== 'web-app' || !meta.webApp) {
        throw new Error(`${meta.fullName} is not a launchable web application.`);
      }
      const url = await this.webApps.launch(projectId, meta.repoDir, meta.webApp);
      this.launchedWebApps.set(projectId, url);
      return url;
    });
  }

  ownsWebAppUrl(projectId: string, url: string): boolean {
    return this.webApps.ownsUrl(projectId, url);
  }

  stopWebApp(projectId: string): void {
    this.webApps.stop(projectId);
    this.launchedWebApps.delete(projectId);
  }

  cancelInstallation(projectId: string): boolean {
    const controller = this.installControllers.get(projectId);
    controller?.abort();
    const generation = this.generationControllers.get(projectId);
    generation?.forEach((operation) => operation.abort());
    if (this.webApps.cancelInstall(projectId)) return true;
    if (this.pythonTools.cancel(projectId)) return true;
    if (this.nodeTools.cancel(projectId)) return true;
    if (this.managedTools.cancel(projectId)) return true;
    return this.nativeInstall.cancel(projectId) || !!controller || !!generation;
  }

  stopAllWebApps(): void {
    this.webApps.stopAll();
    this.launchedWebApps.clear();
  }

  /** Check whether the upstream repo has new commits since the last install. */
  async checkForUpdates(projectId: string): Promise<{ hasUpdate: boolean; behindBy: number; checked: boolean }> {
    return this.withProjectLock(projectId, () => this.doCheckForUpdates(projectId));
  }

  private async doCheckForUpdates(projectId: string): Promise<{ hasUpdate: boolean; behindBy: number; checked: boolean }> {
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

  /** Stage and verify an update before replacing the installed project. */
  async applyUpdate(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.withCancelableProjectOperation(projectId, (signal) => this.doApplyUpdate(projectId, llmClient, onProgress, signal));
  }

  private async doApplyUpdate(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<UISchema> {
    const meta = this.getMeta(projectId);
    if (!meta) throw new Error(`Project "${projectId}" not found`);
    if (meta.projectType === 'web-app' || meta.executionMode === 'web') {
      throw new Error('This update is only available for command-line projects.');
    }

    const projectDir = this.getProjectDir(projectId);
    const repoDir = path.join(projectDir, 'repo');
    if (!fs.lstatSync(repoDir).isDirectory() || !fs.lstatSync(path.join(repoDir, '.git')).isDirectory()) {
      throw new Error('The installed repository cannot be staged for an update.');
    }
    const stagingDir = fs.mkdtempSync(path.join(projectDir, '.update-'));
    const stagedRepo = path.join(stagingDir, 'repo');
    let candidateImage: string | undefined;
    let published = false;
    let keepStagingDir = false;
    const send = this.reportProgress(projectId, onProgress);
    try {
      send('cloning', 'Preparing the repository update…');
      await fs.promises.cp(repoDir, stagedRepo, { recursive: true, verbatimSymlinks: true });
      signal?.throwIfAborted();
      await execFileAsync('git', ['pull', 'origin', '--ff-only'], { cwd: stagedRepo, timeout: 60_000, signal });
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: stagedRepo, timeout: 5_000, signal });
      const commitSha = stdout.trim();

      const nativeBinary = meta.executionMode === 'docker' ? undefined : meta.nativeBinary;
      const stack = StackDetector.detect(stagedRepo);
      const analyzerCommand = nativeBinary ? [nativeBinary] : this.buildAnalyzerCommand(stack, KnownToolRegistry.lookup(projectId));
      if (!nativeBinary) {
        send('building', 'Building the updated Docker image…');
        candidateImage = `gui-bridge-${meta.projectId.toLowerCase()}:${randomUUID()}`;
        await this.imageBuilder.buildForProject(projectId, stagedRepo, stack, (line) => send('building', line), candidateImage, signal);
      }

      const updated = await this.generateVerifiedSchema({
        ...meta,
        analyzerCommand,
        commitSha,
        dockerImage: candidateImage ?? meta.dockerImage,
        installedAt: new Date().toISOString(),
        repoDir: stagedRepo,
      }, llmClient, send, signal);
      signal?.throwIfAborted();
      this.publishInstallation(stagingDir, updated.meta, updated.schema);
      published = true;

      if (candidateImage && meta.dockerImage && meta.dockerImage !== candidateImage) {
        await this.retainRollbackImage(projectDir, meta.dockerImage);
      }
      send('complete', 'Updated!');
      return updated.schema;
    } catch (error) {
      keepStagingDir = error instanceof ProjectRollbackError;
      const message = error instanceof Error ? error.message : String(error);
      send('error', message);
      throw error;
    } finally {
      if (!published && candidateImage) {
        await this.docker.removeImage(candidateImage).catch(() => {});
      }
      if (!keepStagingDir) await this.removeStagingDir(stagingDir);
    }
  }

  /** Retag the previous image before releasing its public name. On any failure
   * leave the original tag in place so the backup remains runnable. */
  private async retainRollbackImage(projectDir: string, original: string): Promise<void> {
    const projectId = path.basename(projectDir);
    if (!this.ownedImageTag(projectId, original) || !this.readRollbackBackup(projectId, path.join(projectDir, '.previous'))) return;
    const repository = `gui-bridge-${path.basename(projectDir).toLowerCase()}`;
    const tag = `rollback-${randomUUID()}`;
    const alias = `${repository}:${tag}`;
    const backupDir = path.join(projectDir, '.previous');
    const metaPath = path.join(backupDir, 'previous-2');
    const schemaPath = path.join(backupDir, 'previous-1');
    let originalSchema: UISchema | undefined;
    try {
      await this.docker.tagImage(original, repository, tag);
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta;
      if (fs.existsSync(schemaPath)) {
        const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as UISchema;
        originalSchema = schema;
        this.writeJsonAtomic(schemaPath, { ...schema, dockerImage: alias });
      }
      this.writeJsonAtomic(metaPath, { ...meta, dockerImage: alias });
      await this.docker.removeImage(original);
    } catch {
      // If the metadata write failed, keep the backup pointing at the
      // original tag. The original image has not yet been removed.
      if (originalSchema) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta;
          if (meta.dockerImage === original) this.writeJsonAtomic(schemaPath, originalSchema);
        } catch { /* Leave both image tags available for recovery. */ }
      }
    }
  }

  /** Only remove tags created for this project. A damaged metadata file must
   * never authorize removal of an arbitrary Docker image. */
  private ownedImageTag(projectId: string, image: unknown): image is string {
    if (typeof image !== 'string') return false;
    const base = `gui-bridge-${projectId.toLowerCase()}`;
    if (image === base) return true;
    if (!image.startsWith(base + ':')) return false;
    return /^(?:rollback-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(image.slice(base.length + 1));
  }

  /** Read fixed backup paths only. Stored paths are checked against the
   * project's canonical locations before they can be used for restoration. */
  private readRollbackBackup(projectId: string, dir: string): { meta: ProjectMeta; schema?: UISchema } | null {
    try {
      const projectDir = this.getProjectDir(projectId);
      if (!fs.lstatSync(dir).isDirectory() ||
          !fs.lstatSync(path.join(dir, 'previous-0')).isDirectory() ||
          !fs.lstatSync(path.join(dir, 'previous-2')).isFile()) return null;
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'previous-2'), 'utf8')) as ProjectMeta;
      if (meta.projectId !== projectId || meta.status !== 'ready' ||
          typeof meta.owner !== 'string' || typeof meta.repo !== 'string' ||
          !OWNER_RE.test(meta.owner) || !REPO_RE.test(meta.repo) ||
          `${meta.owner}--${meta.repo}` !== projectId ||
          meta.fullName !== `${meta.owner}/${meta.repo}` ||
          (meta.projectType !== undefined && !['cli', 'web-app'].includes(meta.projectType)) ||
          (meta.executionMode !== undefined && !['native', 'docker', 'web'].includes(meta.executionMode)) ||
          meta.repoDir !== path.join(projectDir, 'repo') ||
          typeof meta.dockerImage !== 'string' || typeof meta.installedAt !== 'string' ||
          typeof meta.fullName !== 'string' || typeof meta.description !== 'string' ||
          typeof meta.language !== 'string' || !Number.isFinite(meta.stars)) return null;
      if (meta.projectType === 'web-app' || meta.executionMode === 'web') {
        const app = meta.webApp;
        if (meta.projectType !== 'web-app' || meta.executionMode !== 'web' ||
            meta.dockerImage !== '' ||
            app?.packageManager !== 'npm' || !['dev', 'start', 'serve', 'preview'].includes(app.startScript) ||
            (app.setupScript !== undefined && app.setupScript !== 'setup:local') ||
            !fs.lstatSync(path.join(dir, 'previous-0', 'package.json')).isFile() ||
            meta.schemaPath !== undefined) return null;
        const detected = WebAppDetector.detect(path.join(dir, 'previous-0'));
        if (!detected || detected.startScript !== app.startScript || detected.setupScript !== app.setupScript) return null;
        return { meta };
      }
      if (meta.schemaPath !== path.join(projectDir, 'schema.json') ||
          !fs.lstatSync(path.join(dir, 'previous-1')).isFile()) return null;
      const schema = JSON.parse(fs.readFileSync(path.join(dir, 'previous-1'), 'utf8')) as UISchema;
      if (schema.projectId !== projectId) return null;
      if (meta.executionMode === 'native') {
        if (typeof meta.nativeBinary !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(meta.nativeBinary) ||
            schema.dockerImage !== 'native:' + meta.nativeBinary) return null;
      } else if (!this.ownedImageTag(projectId, meta.dockerImage) || schema.dockerImage !== meta.dockerImage) return null;
      this.schemaValidator.validateForStorage(schema);
      return { meta, schema };
    } catch { return null; }
  }

  /** Publish the verified repository, schema and metadata together. */
  private publishInstallation(stagingDir: string, meta: ProjectMeta, schema?: UISchema): void {
    const projectDir = this.getProjectDir(meta.projectId);
    const url = this.launchedWebApps.get(meta.projectId);
    if (url && this.webApps.ownsUrl(meta.projectId, url)) {
      throw new Error('Stop the running web application before replacing it.');
    }
    const current = this.getMeta(meta.projectId);
    if (current?.status === 'ready' && (meta.status !== 'ready' || (meta.projectType !== 'web-app' && !schema))) {
      throw new Error('The replacement is incomplete. Your existing installation was kept.');
    }
    const backupDir = path.join(projectDir, '.previous');
    const olderDir = path.join(projectDir, `.older-${randomUUID()}`);
    const stagedMeta = path.join(stagingDir, 'meta.json');
    const stagedSchema = path.join(stagingDir, 'schema.json');
    const schemaPath = path.join(projectDir, 'schema.json');
    this.writeJsonAtomic(stagedMeta, {
      ...meta,
      repoDir: path.join(projectDir, 'repo'),
      schemaPath: schema ? schemaPath : undefined,
    });
    if (schema) {
      this.schemaValidator.validateForStorage(schema);
      this.writeJsonAtomic(stagedSchema, schema);
    }
    const hadPrevious = !!this.getMeta(meta.projectId);
    const hadBackup = fs.existsSync(backupDir);
    const priorBackup = hadBackup ? this.readRollbackBackup(meta.projectId, backupDir) : null;
    if (hadBackup) fs.renameSync(backupDir, olderDir);
    try {
      fs.mkdirSync(backupDir);
      publishProjectFiles(stagingDir, [
        { staged: meta.repoDir, target: path.join(projectDir, 'repo') },
        { staged: schema ? stagedSchema : undefined, target: schemaPath },
        { staged: stagedMeta, target: path.join(projectDir, 'meta.json') },
      ], backupDir);
    } catch (error) {
      if (!(error instanceof ProjectRollbackError)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
        if (hadBackup) fs.renameSync(olderDir, backupDir);
      }
      throw error;
    } finally {
      this.metadataCache.delete(path.join(projectDir, 'meta.json'));
    }
    const validBackup = hadPrevious && this.readRollbackBackup(meta.projectId, backupDir);
    if (!validBackup) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
        if (hadBackup && priorBackup) fs.renameSync(olderDir, backupDir);
      } catch { /* Published successfully. */ }
      if (hadBackup && priorBackup) return;
    }
    if (hadBackup) {
      try {
        const obsolete = priorBackup?.meta;
        if (obsolete && obsolete.executionMode !== 'native' && this.ownedImageTag(meta.projectId, obsolete.dockerImage) &&
            obsolete.dockerImage !== current?.dockerImage && obsolete.dockerImage !== meta.dockerImage) {
          void this.docker.removeImage(obsolete.dockerImage).catch(() => {});
        }
      } catch { /* An incomplete backup may have no image. */ }
      try { fs.rmSync(olderDir, { recursive: true, force: true }); } catch { /* Published successfully. */ }
    }
  }

  /** Restore the previous installation, retaining the current one for another rollback. */
  async rollback(projectId: string): Promise<ProjectMeta> {
    return this.withProjectLock(projectId, async () => {
      const projectDir = this.getProjectDir(projectId);
      const backupDir = path.join(projectDir, '.previous');
      const backup = this.readRollbackBackup(projectId, backupDir);
      if (!backup) throw new Error('No valid previous installation is available.');
      const { meta, schema } = backup;
      const stagingDir = fs.mkdtempSync(path.join(projectDir, '.rollback-'));
      let keep = false;
      try {
        const repoDir = path.join(stagingDir, 'repo');
        await fs.promises.cp(path.join(backupDir, 'previous-0'), repoDir, { recursive: true, verbatimSymlinks: true });
        this.publishInstallation(stagingDir, { ...meta, repoDir }, schema);
        return this.getMeta(projectId)!;
      } catch (error) {
        keep = error instanceof ProjectRollbackError;
        throw error;
      } finally {
        if (!keep) await this.removeStagingDir(stagingDir);
      }
    });
  }

  private async publishVerifiedSchema(meta: ProjectMeta, schema: UISchema): Promise<void> {
    const stagingDir = fs.mkdtempSync(path.join(this.getProjectDir(meta.projectId), '.schema-'));
    let keepStagingDir = false;
    try {
      this.publishStagedProject(meta, schema, stagingDir);
    } catch (error) {
      keepStagingDir = error instanceof ProjectRollbackError;
      throw error;
    } finally {
      if (!keepStagingDir) await this.removeStagingDir(stagingDir);
    }
  }

  private publishStagedProject(
    meta: ProjectMeta,
    schema: UISchema,
    stagingDir: string,
    files: { staged: string; target: string }[] = [],
  ): void {
    const projectDir = this.getProjectDir(meta.projectId);
    const schemaPath = path.join(projectDir, 'schema.json');
    const metaPath = path.join(projectDir, 'meta.json');
    const stagedSchema = path.join(stagingDir, 'schema.json');
    const stagedMeta = path.join(stagingDir, 'meta.json');
    this.schemaValidator.validateForStorage(schema);
    this.writeJsonAtomic(stagedSchema, schema);
    this.writeJsonAtomic(stagedMeta, { ...meta, schemaPath });
    try {
      publishProjectFiles(stagingDir, [...files, { staged: stagedSchema, target: schemaPath }, { staged: stagedMeta, target: metaPath }]);
    } finally {
      this.metadataCache.delete(metaPath);
    }
  }

  private async removeStagingDir(stagingDir: string): Promise<void> {
    await fs.promises.rm(stagingDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  private reportProgress(projectId: string, onProgress: (event: InstallProgressEvent) => void): SmokeContext['send'] {
    return (stage, message) => {
      // An unavailable status file or closed window must never interrupt a publication.
      try { this.installState.update(projectId, stage, message); } catch { /* Continue without persisted progress. */ }
      try { onProgress({ projectId, stage, message }); } catch { /* The receiving window may have closed. */ }
    };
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

  private async checkDockerImage(tag: string, signal: AbortSignal): Promise<boolean> {
    const health = await this.docker.checkHealth();
    signal.throwIfAborted();
    if (!health.ok) throw new Error('Docker is unavailable.');
    return this.docker.imageExists(tag, signal);
  }

  /**
   * Native-first runtime setup for known tools. Returns the verified binary,
   * or null when the project should use Docker instead.
   */
  private async prepareNativeRuntime(
    knownEntry: KnownToolEntry | null | undefined,
    projectId: string,
    send: (stage: InstallProgressEvent['stage'], message: string) => void,
    signal?: AbortSignal,
  ): Promise<{ binary: string; version: string } | null> {
    if (!knownEntry) return null;

    send('installing', `Checking if ${knownEntry.binary} is already installed…`);
    signal?.throwIfAborted();
    const alreadyInstalled = await this.nativeInstall.isInstalled(knownEntry.binary, knownEntry.verifyArgs, signal);
    signal?.throwIfAborted();
    const download = alreadyInstalled.installed ? null : this.managedInstallFor(knownEntry.projectKey);
    const canDownload = !!download;
    const pm = alreadyInstalled.installed ? null : await this.nativeInstall.pickPackageManager(knownEntry.install);
    signal?.throwIfAborted();
    const hasNativeRoute = alreadyInstalled.installed || canDownload || !!pm;
    const mode = chooseInstallMode({
      knownTool: true,
      binaryInstalled: alreadyInstalled.installed,
      managedDownloadAvailable: canDownload,
      packageManagerAvailable: !!pm,
      // Only probe Docker when it is actually the fallback.
      dockerAvailable: hasNativeRoute ? false : (await this.docker.checkHealth()).ok,
    });

    signal?.throwIfAborted();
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
          signal?.throwIfAborted();
          // A cancel must stop the install, not continue into another route.
          if (/cancel/i.test(message) || !pm) throw new Error(`Could not download ${knownEntry.binary}: ${message}`);
          send('installing', `Download failed (${message}) — trying ${pm} instead…`);
        }
      }
      if (!installed) {
        signal?.throwIfAborted();
        send('installing', `Installing ${knownEntry.binary} via ${pm}…`);
        signal?.throwIfAborted();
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

    signal?.throwIfAborted();
    const verified = await this.nativeInstall.verify(knownEntry, signal);
    signal?.throwIfAborted();
    if (!verified) {
      throw new Error(`Could not verify ${knownEntry.binary} after install. Please check your installation.`);
    }
    send('installing', `${knownEntry.binary} ${verified} ready ✓`);
    return { binary: knownEntry.binary, version: verified };
  }

  private saveMeta(meta: ProjectMeta): void {
    const metaPath = path.join(this.getProjectDir(meta.projectId), 'meta.json');
    this.writeJsonAtomic(metaPath, meta);
    this.metadataCache.delete(metaPath);
  }

  private async verifyClassifyAndRepair(meta: ProjectMeta, schema: UISchema, knownTool: boolean, fixtureAttested = false, smoke?: SmokeContext): Promise<{ meta: ProjectMeta; schema: UISchema }> {
    smoke?.signal?.throwIfAborted();
    const executor = await this.executorRouter.forProject(meta);
    smoke?.signal?.throwIfAborted();
    let current = schema;
    let verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested, smoke?.signal);
    const requested = smoke?.intent ? current.workflows[0]?.id : undefined;
    const extraChecks: VerificationCheck[] = [];
    // One broken generated job must not block the tool's working ones: hide
    // the jobs that failed their checks and keep the rest.
    const failedIds = verification.checks
      .filter((check) => check.id.startsWith('workflow:') && check.status === 'failed')
      .map((check) => check.id.slice('workflow:'.length));
    if (requested && failedIds.includes(requested)) throw new Error('The requested job failed verification.');
    if (verification.executableReady && failedIds.length > 0 && verification.runnableWorkflowCount > 0) {
      current = { ...current, workflows: current.workflows.filter((workflow) => !failedIds.includes(workflow.id)) };
      verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested, smoke?.signal);
      extraChecks.push({
        id: 'hidden-workflows', label: 'Jobs hidden because they failed checks', status: 'skipped', detail: failedIds.join(', '),
      });
    }

    // Try each remaining job once on a sample input, repairing what fails.
    if (smoke && verification.executableReady && current.workflows.length > 0) {
      const outcome = await this.runSmokeTests(current, executor, smoke);
      if (outcome) {
        current = outcome.schema;
        const failed = outcome.results.filter((r) => r.status === 'failed').map((r) => r.workflowId);
        if (requested && failed.includes(requested)) throw new Error('The requested job did not pass its sample test.');
        const survivors = outcome.results.filter((r) => r.status !== 'failed').length;
        // Hide failing jobs only while something else still works.
        const hidden = survivors > 0 ? failed : [];
        if (hidden.length > 0) current = { ...current, workflows: current.workflows.filter((w) => !hidden.includes(w.id)) };
        if (hidden.length > 0 || outcome.repairedIds.length > 0) {
          if (outcome.repairedIds.length) fixtureAttested = false;
          verification = await this.verifier.verify(current, executor, meta.analyzerCommand, fixtureAttested, smoke?.signal);
        }
        for (const result of outcome.results) {
          extraChecks.push({
            id: `smoke:${result.workflowId}`, label: result.name,
            status: result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'skipped',
            detail: result.status === 'passed'
              ? (result.repaired ? `${result.detail} CLUI fixed it first.` : result.detail)
              : result.status === 'failed'
                ? unsupportedInput(result.detail) ? 'Unsupported input format.' : 'Failed on a sample file.'
                : 'No sample test completed.',
          });
        }
        if (hidden.length > 0) {
          extraChecks.push({ id: 'hidden-after-test', label: 'Jobs hidden because they failed a test', status: 'skipped', detail: hidden.join(', ') });
        }
      }
    }
    if (current.workflows.some(workflow => executionProblems(workflow).length)) {
      throw new Error('The setup contains unresolved inputs.');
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
    smoke.signal?.throwIfAborted();
    if (!smoke.confirm) return null;
    const maybeRaw = smoke.llm as (ILLMClient & Partial<RawCompletionClient>) | null;
    const llm = this.canAutoRepair?.() && maybeRaw && typeof maybeRaw.rawComplete === 'function'
      ? (maybeRaw as RawCompletionClient)
      : null;
    try {
      return await new SmokeTester({
        executor, llm, intent: smoke.intent, signal: smoke.signal,
        sampleExtensions, writeSampleFile,
        confirm: smoke.confirm,
        onProgress: (message) => smoke.send('verifying', message),
      }).test(schema);
    } catch {
      smoke.signal?.throwIfAborted();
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
    // A package can expose a console script even when python -m does nothing.
    if (stack.language === 'python' && stack.consoleScript) return [stack.consoleScript];
    return stack.analyzerCommand;
  }
}
