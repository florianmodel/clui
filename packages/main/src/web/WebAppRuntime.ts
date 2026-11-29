import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import type { WebAppDefinition } from './WebAppDetector.js';
import { executableEnvironment, resolveExecutable } from '../runtime/SystemPath.js';

interface RunningApp {
  process: ChildProcess;
  url: string;
}

interface ActiveInstall {
  process: ChildProcess;
  cancel: () => void;
}

export class WebAppRuntime {
  private running = new Map<string, RunningApp>();
  private activeInstalls = new Map<string, ActiveInstall>();

  async install(projectId: string, repoDir: string, definition: WebAppDefinition, onProgress: (message: string) => void): Promise<void> {
    const npm = resolveExecutable('npm');
    const installArgs = fs.existsSync(path.join(repoDir, 'package-lock.json'))
      ? ['ci']
      : ['install'];
    onProgress(`Running npm ${installArgs[0]}…`);
    await this.runToCompletion(projectId, npm, installArgs, repoDir, onProgress, 15 * 60_000);

    if (definition.setupScript) {
      const exampleEnv = path.join(repoDir, '.env.example');
      const developmentEnv = path.join(repoDir, '.env.development');
      if (fs.existsSync(exampleEnv) && !fs.existsSync(developmentEnv)) {
        fs.copyFileSync(exampleEnv, developmentEnv, fs.constants.COPYFILE_EXCL);
        onProgress('Created .env.development from the repository example.');
      }
      onProgress(`Running npm run ${definition.setupScript}…`);
      await this.runToCompletion(
        projectId,
        npm,
        ['run', definition.setupScript],
        repoDir,
        onProgress,
        30 * 60_000,
        /\b(all|setup).*(success|successful|successfully|complete|completed|downloaded)\b/i,
      );
    }
  }

  cancelInstall(projectId: string): boolean {
    const active = this.activeInstalls.get(projectId);
    if (!active) return false;
    active.cancel();
    return true;
  }

  async launch(projectId: string, repoDir: string, definition: WebAppDefinition): Promise<string> {
    const existing = this.running.get(projectId);
    if (existing && existing.process.exitCode === null) return existing.url;

    const port = await this.reservePort();
    const url = `http://127.0.0.1:${port}`;
    const args = ['run', definition.startScript];
    if (definition.framework === 'vite') {
      args.push('--', '--host', '127.0.0.1', '--port', String(port));
    }

    const npm = resolveExecutable('npm');
    const child = spawn(npm, args, {
      cwd: repoDir,
      env: executableEnvironment({
        BROWSER: 'none',
        HOST: '127.0.0.1',
        PORT: String(port),
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.running.set(projectId, { process: child, url });
    child.once('exit', () => this.running.delete(projectId));

    try {
      await this.waitUntilReady(url, child);
      return url;
    } catch (error) {
      child.kill();
      this.running.delete(projectId);
      throw error;
    }
  }

  stop(projectId: string): void {
    const running = this.running.get(projectId);
    if (!running) return;
    running.process.kill();
    this.running.delete(projectId);
  }

  stopAll(): void {
    for (const projectId of this.running.keys()) this.stop(projectId);
  }

  private async runToCompletion(
    projectId: string,
    command: string,
    args: string[],
    cwd: string,
    onProgress: (message: string) => void,
    timeoutMs: number,
    successPattern?: RegExp,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd,
        env: executableEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      let lastError = '';
      let finished = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let successTimer: ReturnType<typeof setTimeout> | undefined;

      const terminate = () => {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
          else child.kill('SIGTERM');
        } catch {
          child.kill('SIGTERM');
        }
      };
      const cleanup = () => {
        clearTimeout(totalTimer);
        if (idleTimer) clearTimeout(idleTimer);
        if (successTimer) clearTimeout(successTimer);
        this.activeInstalls.delete(projectId);
      };
      const succeed = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve();
      };
      const fail = (error: Error) => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(error);
      };
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          terminate();
          fail(new Error('The setup command produced no output for 3 minutes and was stopped. Open Debug details for the last output.'));
        }, 3 * 60_000);
      };
      const totalTimer = setTimeout(() => {
        terminate();
        fail(new Error(`${path.basename(command)} ${args.join(' ')} timed out.`));
      }, timeoutMs);
      this.activeInstalls.set(projectId, {
        process: child,
        cancel: () => {
          terminate();
          fail(new Error('Installation canceled.'));
        },
      });
      onProgress(`$ ${path.basename(command)} ${args.join(' ')}`);
      resetIdleTimer();
      const handle = (chunk: Buffer) => {
        const lines = chunk.toString().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length > 0) {
          lastError = lines[lines.length - 1];
          for (const line of lines) onProgress(line);
          resetIdleTimer();
          if (successPattern && lines.some((line) => successPattern.test(line))) {
            if (successTimer) clearTimeout(successTimer);
            successTimer = setTimeout(() => {
              onProgress('Setup reported success; closing its lingering process wrapper.');
              terminate();
              succeed();
            }, 5_000);
          }
        }
      };
      child.stdout?.on('data', handle);
      child.stderr?.on('data', handle);
      child.once('error', (error) => {
        fail(error);
      });
      child.once('exit', (code) => {
        if (code === 0) succeed();
        else fail(new Error(lastError || `${path.basename(command)} exited with code ${code ?? 'unknown'}.`));
      });
    });
  }

  private async reservePort(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        server.close((error) => error ? reject(error) : resolve(port));
      });
    });
  }

  private async waitUntilReady(url: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`The local web app stopped during startup (exit code ${child.exitCode}).`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
        if (response.ok || response.status < 500) return;
      } catch {
        // The server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error('The local web app did not become ready within 90 seconds.');
  }
}
