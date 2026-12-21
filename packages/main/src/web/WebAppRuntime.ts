import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import type { WebAppDefinition } from './WebAppDetector.js';
import { executableEnvironment, resolveExecutable } from '../runtime/SystemPath.js';

interface RunningApp {
  process: ChildProcess;
  ready: Promise<string>;
  url: string;
  startup: AbortController;
}

interface ActiveInstall {
  process: ChildProcess;
  cancel: () => void;
}

function terminateProcessTree(child: ChildProcess): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM');
      return;
    } catch {
      // The process group may already have exited.
    }
  }
  child.kill('SIGTERM');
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
    if (existing) return existing.ready;

    const port = await this.reservePort();
    const pending = this.running.get(projectId);
    if (pending) return pending.ready;
    const url = `http://127.0.0.1:${port}`;
    const args = ['run', definition.startScript];
    if (definition.framework === 'next') {
      args.push('--', '--hostname', '127.0.0.1', '--port', String(port));
    } else if (['vite', 'astro', 'nuxt', '@angular/core', '@sveltejs/kit'].includes(definition.framework ?? '')) {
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
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    });
    const startup = new AbortController();
    const stopIfCurrent = () => {
      if (this.running.get(projectId)?.process === child) this.stop(projectId);
    };
    child.once('error', (error) => startup.abort(error));
    child.once('exit', (code, signal) => {
      startup.abort(new Error(`The local web app stopped (exit code or signal: ${code ?? signal}).`));
      stopIfCurrent();
    });
    const ready = this.waitUntilReady(url, startup.signal)
      .then(() => url)
      .catch((error: unknown) => {
        stopIfCurrent();
        throw error;
      });
    this.running.set(projectId, { process: child, ready, startup, url });
    return ready;
  }

  ownsUrl(projectId: string, url: string): boolean {
    const running = this.running.get(projectId);
    return !!running && !running.startup.signal.aborted && running.url === url;
  }

  stop(projectId: string): void {
    const running = this.running.get(projectId);
    if (!running) return;
    this.running.delete(projectId);
    running.startup.abort(new Error('The local web app was stopped.'));
    terminateProcessTree(running.process);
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

      const terminate = () => terminateProcessTree(child);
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

  private async waitUntilReady(url: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      try {
        const response = await fetch(url, {
          redirect: 'manual',
          signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
        });
        if (response.body) void response.body.cancel().catch(() => undefined);
        signal.throwIfAborted();
        if (response.status < 500) return;
      } catch {
        signal.throwIfAborted();
        // The server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error('The local web app did not become ready within 90 seconds.');
  }
}
