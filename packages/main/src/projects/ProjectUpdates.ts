import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import type { InstallProgressEvent, ProjectMeta, UISchema } from '@gui-bridge/shared';
import type { ILLMClient } from '../analyzer/LLMClient.js';
import { StackDetector } from '../analyzer/StackDetector.js';
import type { DockerManager } from '../docker/DockerManager.js';
import type { ImageBuilder } from '../docker/ImageBuilder.js';
import { KnownToolRegistry } from '../native/index.js';
import { buildAnalyzerCommand } from './install-mode.js';
import type { InstallationPublisher } from './InstallationPublisher.js';
import { ProjectRollbackError, removeStagingDir } from './project-publication.js';
import type { SmokeContext } from './ProjectManager.js';

const execFileAsync = promisify(execFile);

export interface UpdateHost {
  docker: DockerManager;
  imageBuilder: ImageBuilder;
  publisher: InstallationPublisher;
  getMeta: (projectId: string) => ProjectMeta | null;
  getProjectDir: (projectId: string) => string;
  reportProgress: (projectId: string, onProgress: (event: InstallProgressEvent) => void) => SmokeContext['send'];
  generateVerifiedSchema: (
    meta: ProjectMeta,
    llmClient: ILLMClient,
    send: SmokeContext['send'],
    signal?: AbortSignal,
  ) => Promise<{ meta: ProjectMeta; schema: UISchema }>;
}

export async function checkProjectForUpdates(host: Pick<UpdateHost, 'getMeta'>, projectId: string): Promise<{ hasUpdate: boolean; behindBy: number; checked: boolean }> {
  const meta = host.getMeta(projectId);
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
export async function applyProjectUpdate(
  host: UpdateHost,
  projectId: string,
  llmClient: ILLMClient,
  onProgress: (event: InstallProgressEvent) => void,
  signal?: AbortSignal,
): Promise<UISchema> {
  const meta = host.getMeta(projectId);
  if (!meta) throw new Error(`Project "${projectId}" not found`);
  if (meta.projectType === 'web-app' || meta.executionMode === 'web') {
    throw new Error('This update is only available for command-line projects.');
  }

  const projectDir = host.getProjectDir(projectId);
  const repoDir = path.join(projectDir, 'repo');
  if (!fs.lstatSync(repoDir).isDirectory() || !fs.lstatSync(path.join(repoDir, '.git')).isDirectory()) {
    throw new Error('The installed repository cannot be staged for an update.');
  }
  const stagingDir = fs.mkdtempSync(path.join(projectDir, '.update-'));
  const stagedRepo = path.join(stagingDir, 'repo');
  let candidateImage: string | undefined;
  let published = false;
  let keepStagingDir = false;
  const send = host.reportProgress(projectId, onProgress);
  try {
    send('cloning', 'Preparing the repository update…');
    await fs.promises.cp(repoDir, stagedRepo, { recursive: true, verbatimSymlinks: true });
    signal?.throwIfAborted();
    await execFileAsync('git', ['pull', 'origin', '--ff-only'], { cwd: stagedRepo, timeout: 60_000, signal });
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: stagedRepo, timeout: 5_000, signal });
    const commitSha = stdout.trim();

    const nativeBinary = meta.executionMode === 'docker' ? undefined : meta.nativeBinary;
    const stack = StackDetector.detect(stagedRepo);
    const analyzerCommand = nativeBinary ? [nativeBinary] : buildAnalyzerCommand(stack, KnownToolRegistry.lookup(projectId));
    if (!nativeBinary) {
      send('building', 'Building the updated Docker image…');
      candidateImage = `gui-bridge-${meta.projectId.toLowerCase()}:${randomUUID()}`;
      await host.imageBuilder.buildForProject(projectId, stagedRepo, stack, (line) => send('building', line), candidateImage, signal);
    }

    const updated = await host.generateVerifiedSchema({
      ...meta,
      analyzerCommand,
      commitSha,
      dockerImage: candidateImage ?? meta.dockerImage,
      installedAt: new Date().toISOString(),
      repoDir: stagedRepo,
    }, llmClient, send, signal);
    signal?.throwIfAborted();
    host.publisher.publishInstallation(stagingDir, updated.meta, updated.schema);
    published = true;

    if (candidateImage && meta.dockerImage && meta.dockerImage !== candidateImage) {
      await host.publisher.retainRollbackImage(projectDir, meta.dockerImage);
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
      await host.docker.removeImage(candidateImage).catch(() => {});
    }
    if (!keepStagingDir) await removeStagingDir(stagingDir);
  }
}
