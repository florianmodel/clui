import { unsupportedInput } from '@gui-bridge/shared';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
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
import { buildAnalyzerCommand } from './install-mode.js';
import { managedToolStore, nodeToolInstaller, pythonToolInstaller, type ManagedToolStore, type NodeToolInstaller, type PythonToolInstaller } from '../tools/index.js';
import { InstallStateStore } from './InstallStateStore.js';
import { WorkflowVerifier } from './WorkflowVerifier.js';
import { SchemaValidator, UnsupportedTaskError } from '../analyzer/SchemaValidator.js';
import { sanitizeIntent } from '../analyzer/prompts/generate-schema.js';
import type { RawCompletionClient } from '../analyzer/WorkflowRepair.js';
import { SmokeTester, type SmokeConsent } from './SmokeTester.js';
import { sandboxAvailable } from '../executor/sandbox-profile.js';
import { sampleExtensions, writeSampleFile } from './SampleFiles.js';
import { WebAppDetector, WebAppRuntime } from '../web/index.js';
import { ownedImageTag, ProjectRollbackError, removeStagingDir, writeJsonAtomic } from './project-publication.js';
import { ProjectLocks } from './ProjectLocks.js';
import { InstallationPublisher, OWNER_RE, REPO_RE } from './InstallationPublisher.js';
import { prepareNativeRuntime } from './NativeRuntime.js';
import { applyProjectUpdate, checkProjectForUpdates, type UpdateHost } from './ProjectUpdates.js';
import { classifyInstallError } from './install-errors.js';
import { pinNetworkToStored } from './FixedJob.js';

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

export interface SmokeContext {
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
  private readonly locks = new ProjectLocks((projectId) => this.getProjectDir(projectId));
  private readonly installControllers = new Map<string, AbortController>();
  private readonly generationControllers = this.locks.generationControllers;
  private readonly installsInFlight = new Map<string, { task?: string; result: Promise<ProjectMeta> }>();
  private readonly publisher: InstallationPublisher;
  /** Serializes install/update/remove per project id. */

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
    this.publisher = new InstallationPublisher({
      docker,
      webApps: this.webApps,
      launchedWebApps: this.launchedWebApps,
      metadataCache: this.metadataCache,
      schemaValidator: this.schemaValidator,
      getProjectDir: (projectId) => this.getProjectDir(projectId),
      getMeta: (projectId) => this.getMeta(projectId),
    });
  }

  /** Hold the project stable while a schema run resolves and executes. */
  async withProjectLease<T>(projectId: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.locks.withProjectLease(projectId, operation, signal);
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
    const run = this.locks.withProjectLock(projectId, () =>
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
        this.publisher.publishInstallation(stagingDir, meta);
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
        this.publisher.publishInstallation(stagingDir, meta);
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
          analyzerCommand: native ? [native.binary] : buildAnalyzerCommand(stack, knownEntry),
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
        this.publisher.publishInstallation(stagingDir, meta, verified.schema);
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
          buildAnalyzerCommand(stack, knownEntry),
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
          : buildAnalyzerCommand(stack, knownEntry),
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
      this.publisher.publishInstallation(stagingDir, meta, verifiedSchema);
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
      try { this.installState.fail(projectId, msg, classifyInstallError(msg)); } catch { /* Progress is advisory. */ }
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
      if (!keepStagingDir) await removeStagingDir(stagingDir);
    }
  }

  /** Generate (or regenerate) UI schema for an already-installed project. */
  async generateSchema(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.locks.withCancelableProjectOperation(projectId, (signal) => this.doGenerateSchema(projectId, llmClient, onProgress, signal));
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
      await this.publisher.publishVerifiedSchema(updated.meta, updated.schema);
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
      if (this.publisher.readRollbackBackup(projectId, path.join(this.getProjectDir(projectId), '.previous'))) copy.canRollback = true;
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
    return this.locks.withProjectLock(meta.projectId, async () => {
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
      await this.publisher.publishVerifiedSchema({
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
    await this.locks.withProjectLock(projectId, () => this.doUninstall(projectId));
  }

  private async doUninstall(projectId: string): Promise<void> {
    const meta = this.getMeta(projectId);
    this.webApps.stop(projectId);
    if (meta?.executionMode !== 'native' && ownedImageTag(projectId, meta?.dockerImage)) {
      await this.docker.removeImage(meta!.dockerImage);
    }
    const previous = this.publisher.readRollbackBackup(projectId, path.join(this.getProjectDir(projectId), '.previous'))?.meta;
    if (previous && previous.executionMode !== 'native' && previous.dockerImage !== meta?.dockerImage &&
        ownedImageTag(projectId, previous.dockerImage)) {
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
    return this.locks.withProjectLock(projectId, async () => {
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

  /** Cancel every setup, generation and tool install in progress, for use at quit. */
  cancelAllInstallations(): void {
    const projectIds = new Set([
      ...this.installControllers.keys(),
      ...this.generationControllers.keys(),
      ...this.listInstalled().map((meta) => meta.projectId),
    ]);
    for (const projectId of projectIds) this.cancelInstallation(projectId);
    this.nativeInstall.cancelAll();
  }

  stopAllWebApps(): void {
    this.webApps.stopAll();
    this.launchedWebApps.clear();
  }

  /** Check whether the upstream repo has new commits since the last install. */
  async checkForUpdates(projectId: string): Promise<{ hasUpdate: boolean; behindBy: number; checked: boolean }> {
    return this.locks.withProjectLock(projectId, () => checkProjectForUpdates({ getMeta: (id) => this.getMeta(id) }, projectId));
  }

  /** Stage and verify an update before replacing the installed project. */
  async applyUpdate(
    projectId: string,
    llmClient: ILLMClient,
    onProgress: (event: InstallProgressEvent) => void,
  ): Promise<UISchema> {
    return this.locks.withCancelableProjectOperation(projectId, (signal) => applyProjectUpdate(this.updateHost(), projectId, llmClient, onProgress, signal));
  }

  private updateHost(): UpdateHost {
    return {
      docker: this.docker,
      imageBuilder: this.imageBuilder,
      publisher: this.publisher,
      getMeta: (projectId) => this.getMeta(projectId),
      getProjectDir: (projectId) => this.getProjectDir(projectId),
      reportProgress: (projectId, onProgress) => this.reportProgress(projectId, onProgress),
      generateVerifiedSchema: (meta, llmClient, send, signal) => this.generateVerifiedSchema(meta, llmClient, send, signal),
    };
  }

  /** Restore the previous installation, retaining the current one for another rollback. */
  async rollback(projectId: string): Promise<ProjectMeta> {
    return this.locks.withProjectLock(projectId, async () => {
      const projectDir = this.getProjectDir(projectId);
      const backupDir = path.join(projectDir, '.previous');
      const backup = this.publisher.readRollbackBackup(projectId, backupDir);
      if (!backup) throw new Error('No valid previous installation is available.');
      const { meta, schema } = backup;
      const stagingDir = fs.mkdtempSync(path.join(projectDir, '.rollback-'));
      let keep = false;
      try {
        const repoDir = path.join(stagingDir, 'repo');
        await fs.promises.cp(path.join(backupDir, 'previous-0'), repoDir, { recursive: true, verbatimSymlinks: true });
        this.publisher.publishInstallation(stagingDir, { ...meta, repoDir }, schema);
        return this.getMeta(projectId)!;
      } catch (error) {
        keep = error instanceof ProjectRollbackError;
        throw error;
      } finally {
        if (!keep) await removeStagingDir(stagingDir);
      }
    });
  }

  private reportProgress(projectId: string, onProgress: (event: InstallProgressEvent) => void): SmokeContext['send'] {
    return (stage, message) => {
      // An unavailable status file or closed window must never interrupt a publication.
      try { this.installState.update(projectId, stage, message); } catch { /* Continue without persisted progress. */ }
      try { onProgress({ projectId, stage, message }); } catch { /* The receiving window may have closed. */ }
    };
  }

  private async checkDockerImage(tag: string, signal: AbortSignal): Promise<boolean> {
    const health = await this.docker.checkHealth();
    signal.throwIfAborted();
    if (!health.ok) throw new Error('Docker is unavailable.');
    return this.docker.imageExists(tag, signal);
  }

  private prepareNativeRuntime(
    knownEntry: KnownToolEntry | null | undefined,
    projectId: string,
    send: (stage: InstallProgressEvent['stage'], message: string) => void,
    signal?: AbortSignal,
  ): Promise<{ binary: string; version: string } | null> {
    const { docker, nativeInstall, managedTools, pythonTools, nodeTools } = this;
    return prepareNativeRuntime({ docker, nativeInstall, managedTools, pythonTools, nodeTools }, knownEntry, projectId, send, signal);
  }

  private saveMeta(meta: ProjectMeta): void {
    const metaPath = path.join(this.getProjectDir(meta.projectId), 'meta.json');
    writeJsonAtomic(metaPath, meta);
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
}
