import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { StackInfo } from '../analyzer/types.js';
import { KnownToolRegistry } from '../native/KnownToolRegistry.js';
import { executableSearchPath } from '../runtime/SystemPath.js';

// Dockerfile map sourced from KnownToolRegistry (single source of truth)
const KNOWN_TOOL_DOCKERFILES = KnownToolRegistry.toDockerfileMap();

/**
 * Builds Docker images for installed projects.
 * Checks the known-tool table first, then falls back to repo Dockerfile or
 * auto-generated one based on stack detection.
 */
export class ImageBuilder {
  /**
   * Build (or reuse) a Docker image for the project.
   * Returns the image tag on success.
   */
  async buildForProject(
    projectId: string,
    repoDir: string,
    stack: StackInfo,
    onLog: (line: string) => void,
    imageTag = `gui-bridge-${projectId}`.toLowerCase(),
    signal?: AbortSignal,
  ): Promise<string> {
    signal?.throwIfAborted();
    const knownKey = projectId.toLowerCase();
    const knownDockerfile = KNOWN_TOOL_DOCKERFILES[knownKey];

    const existingDockerfile = path.join(repoDir, 'Dockerfile');
    let generatedDockerfile: string | undefined;

    if (knownDockerfile) {
      onLog(`Using optimized Dockerfile for ${projectId}…`);
      generatedDockerfile = knownDockerfile;
    } else if (fs.existsSync(existingDockerfile)) {
      onLog(`Found Dockerfile — building from it…`);
    } else {
      onLog(`No Dockerfile found — generating one for ${stack.language} project…`);
      generatedDockerfile = this.generateDockerfile(stack, repoDir);
    }

    if (!generatedDockerfile) {
      await this.dockerBuild(imageTag, existingDockerfile, repoDir, onLog, signal);
      return imageTag;
    }

    // The build context may already contain files or links with fixed names.
    const dockerfilePath = path.join(repoDir, `.gui-bridge-${randomUUID()}.Dockerfile`);
    fs.writeFileSync(dockerfilePath, generatedDockerfile, { encoding: 'utf8', flag: 'wx' });
    try {
      await this.dockerBuild(imageTag, dockerfilePath, repoDir, onLog, signal);
    } finally {
      fs.rmSync(dockerfilePath, { force: true });
    }

    return imageTag;
  }

  /** Run `docker build` as a child process, streaming output to onLog. */
  private dockerBuild(
    tag: string,
    dockerfilePath: string,
    contextPath: string,
    onLog: (line: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const proc = spawn('docker', ['build', '-t', tag, '-f', dockerfilePath, contextPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        // A Finder-launched app's PATH misses docker and its credential helpers.
        env: { ...process.env, PATH: executableSearchPath() },
      });
      let timedOut = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        proc.kill('SIGTERM');
        killTimer = setTimeout(() => proc.kill('SIGKILL'), 2_000);
      };
      const timer = setTimeout(() => { timedOut = true; stop(); }, 20 * 60_000);
      signal?.addEventListener('abort', stop, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        signal?.removeEventListener('abort', stop);
      };

      const emit = (data: Buffer) => {
        for (const line of data.toString().split('\n')) {
          const t = line.trim();
          if (t) onLog(t);
        }
      };

      proc.stdout.on('data', emit);
      proc.stderr.on('data', emit);

      proc.on('close', (code) => {
        cleanup();
        if (signal?.aborted) {
          reject(signal.reason);
        } else if (timedOut) {
          reject(new Error('Docker build timed out.'));
        } else if (code === 0) {
          resolve();
        } else {
          reject(new Error(`docker build failed with exit code ${code}`));
        }
      });

      proc.on('error', (error) => { cleanup(); reject(error); });
    });
  }

  private generateDockerfile(stack: StackInfo, repoDir: string): string {
    switch (stack.language) {
      case 'python':
        return this.pythonDockerfile(stack, repoDir);
      case 'node':
        return this.nodeDockerfile();
      case 'rust':
        return this.rustDockerfile();
      case 'go':
        return this.goDockerfile();
      default:
        return this.genericDockerfile();
    }
  }

  private pythonDockerfile(stack: StackInfo, repoDir: string): string {
    const pythonVersion = this.detectPythonVersion(repoDir) ?? '3.12';

    let installStep = '';
    if (stack.keyFiles.includes('pyproject.toml') || stack.keyFiles.includes('setup.py')) {
      installStep = 'RUN pip install --no-cache-dir .';
    } else if (stack.keyFiles.includes('requirements.txt')) {
      installStep = 'COPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt';
    } else if (stack.keyFiles.includes('Pipfile')) {
      installStep = 'RUN pip install --no-cache-dir pipenv && pipenv install --system --deploy';
    } else {
      installStep = 'RUN pip install --no-cache-dir -e . 2>/dev/null || true';
    }

    return `FROM python:${pythonVersion}-slim
WORKDIR /app
COPY . .
${installStep}
`;
  }

  private nodeDockerfile(): string {
    return `FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .
RUN npm run build 2>/dev/null || true
`;
  }

  private rustDockerfile(): string {
    return `FROM rust:1-slim AS builder
WORKDIR /app
COPY . .
RUN cargo build --release

FROM debian:bookworm-slim
COPY --from=builder /app/target/release /usr/local/bin/
WORKDIR /app
`;
  }

  private goDockerfile(): string {
    return `FROM golang:1.22-slim AS builder
WORKDIR /app
COPY . .
RUN go build -o /usr/local/bin/app .

FROM debian:bookworm-slim
COPY --from=builder /usr/local/bin/app /usr/local/bin/app
WORKDIR /app
`;
  }

  private genericDockerfile(): string {
    return `FROM ubuntu:24.04
RUN apt-get update && apt-get install -y build-essential curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN if [ -f Makefile ]; then make; fi
`;
  }

  private detectPythonVersion(repoDir: string): string | undefined {
    // Check .python-version
    const pvFile = path.join(repoDir, '.python-version');
    if (fs.existsSync(pvFile)) {
      const v = fs.readFileSync(pvFile, 'utf8').trim();
      const match = v.match(/^(\d+\.\d+)/);
      if (match) return match[1];
    }
    // Check pyproject.toml requires-python
    const ppFile = path.join(repoDir, 'pyproject.toml');
    if (fs.existsSync(ppFile)) {
      const content = fs.readFileSync(ppFile, 'utf8');
      const match = content.match(/requires-python\s*=\s*["']>=?\s*(\d+\.\d+)/);
      if (match) return match[1];
    }
    return undefined;
  }
}
