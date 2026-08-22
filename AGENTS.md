# CLUI — AGENTS.md

> Codex reads this file automatically at session start. Keep it updated.

## What is this project?

**CLUI** (formerly GUI Bridge) is a desktop app (Electron) that lets non-technical users run any GitHub CLI tool through an auto-generated graphical interface. Users search for a project, install it (via Docker or native package managers like Homebrew/pip/npm), and the app analyzes the tool's CLI to generate a point-and-click UI.

## Tech Stack

- **App shell:** Electron (TypeScript) — Mac first, then Linux/Windows
- **Frontend:** React + TypeScript (inside Electron renderer)
- **Backend services:** Node.js/TypeScript (Electron main process)
- **Containerization:** Docker (via dockerode) — optional; falls back to Homebrew/pip/npm/cargo
- **CLI analysis:** LLM-powered (Codex API via Anthropic SDK)
- **Package manager:** npm workspaces (monorepo)
- **Bundler:** esbuild (main process) + Vite (renderer)
- **Distribution:** electron-builder → `.dmg` (Mac), `.AppImage`/`.deb` (Linux)

## Project Structure

```
clui/                              # repo root (also Electron app root — "main" in root package.json)
├── AGENTS.md                      # This file
├── CHANGELOG.md                   # Release notes incl. security rationale
├── README.md                      # User-facing docs
├── package.json                   # Root workspace + dev/build scripts
├── tsconfig.json                  # Project-references config
├── packages/
│   ├── main/                      # Electron main process (vitest tests live beside sources in __tests__/)
│   │   ├── build.mjs              # esbuild bundler (outputs dist/index.js + dist/preload.js)
│   │   └── src/
│   │       ├── index.ts           # Electron entry: windows, permission handlers, legacy-data migration
│   │       ├── menu.ts            # Application menu
│   │       ├── preload.ts         # contextBridge API exposed to renderer (+ drop-path capture)
│   │       ├── paths.ts           # Central path helpers (userData, projects, scripts dirs)
│   │       ├── ErrorLogger.ts     # Owner-only error log (0600), capped records
│   │       ├── analyzer/          # CLI introspection + LLM UI generation
│   │       │   ├── Analyzer.ts, NativeAnalyzer.ts, StackDetector.ts, ReadmeParser.ts
│   │       │   ├── LLMClient.ts, OpenAIClient.ts, MockLLMClient (via LLMClient.ts), models.ts
│   │       │   ├── SchemaCache.ts        # Per-project schema/dump cache (atomic-ish writes)
│   │       │   ├── SchemaValidator.ts    # Structure + STEP_ID_PATTERN + findDangerousWorkflowIds()
│   │       │   ├── prompts/              # generate-schema, fix-command, diagnose-error, …
│   │       │   └── introspectors/        # HelpParser, ArgparseIntrospector, ClickIntrospector
│   │       ├── config/
│   │       │   └── ConfigManager.ts      # safeStorage-encrypted secrets ("encryptedSecrets"), atomic 0600 writes
│   │       ├── docker/
│   │       │   ├── DockerManager.ts      # dockerode wrapper; NetworkMode none, Memory/CPU/PidsLimit caps
│   │       │   ├── ImageBuilder.ts, DockerHealthMonitor.ts
│   │       ├── errors/GUIBridgeError.ts
│   │       ├── executor/
│   │       │   ├── IExecutor.ts, ExecutorRouter.ts, ExecutorBridge.ts
│   │       │   ├── DockerExecutor.ts, NativeExecutor.ts
│   │       │   └── binding-guard.ts      # Execution-boundary step-id backstop
│   │       ├── finder/                   # Finder mode: Folder/FileContextService, FolderActionRunner, recents
│   │       ├── github/
│   │       │   ├── GitHubClient.ts       # api.github.com search + exact-repo lookup
│   │       │   └── ProjectCloner.ts      # Validated clone into projects dir (assertInsideProjectsDir)
│   │       ├── ipc/handlers.ts           # All ipcMain.handle registrations (~1700 lines)
│   │       ├── native/
│   │       │   ├── KnownToolRegistry.ts  # Known tools with brew/pip/npm install cmds
│   │       │   └── NativeInstallManager.ts # brew/pip/npm/cargo installs (cancel + timeout, no sudo apt)
│   │       ├── projects/
│   │       │   ├── ProjectManager.ts     # Install pipeline, per-project lock, verify-before-write
│   │       │   ├── InstallStateStore.ts, HistoryStore.ts, WorkflowVerifier.ts
│   │       ├── registry/TemplateRegistry.ts  # Community schema lookup (validated before use)
│   │       ├── runtime/SystemPath.ts     # PATH resolution + allowlisted child env
│   │       ├── voice/VoiceServiceClient.ts   # Loopback-only local transcription service client
│   │       └── web/
│   │           ├── WebAppDetector.ts     # package.json heuristics → WebAppDefinition
│   │           └── WebAppRuntime.ts      # npm ci/install + dev-server lifecycle (consent required upstream)
│   ├── renderer/                  # React UI (Vite)
│   │   ├── src/
│   │   │   ├── App.tsx            # Classic two-panel layout + onboarding/settings wiring
│   │   │   ├── electron.d.ts      # window.electronAPI types
│   │   │   ├── components/
│   │   │   │   ├── SimpleMode/    # Default UX: MiniSidebar + screens/
│   │   │   │   │   ├── SimpleApp.tsx         # Screen state machine (sequenced navigation)
│   │   │   │   │   ├── components/           # MiniSidebar, SimpleSettings, SupportBadge…
│   │   │   │   │   └── screens/              # Welcome, Discovery, Installing, Compatibility,
│   │   │   │   │                             # WebApp, Transcription, GuidedForm, ResultScreen,
│   │   │   │   │                             # Finder*, Setup
│   │   │   │   ├── DynamicGUI/    # Schema-driven classic UI (WorkflowPanel, StepRenderer, inputs/)
│   │   │   │   ├── ProjectBrowser/, SchemaReview/, AnalysisProgress/, Settings/, Onboarding/, Setup/
│   │   │   │   └── common/        # Shared small components
│   │   │   └── hooks/useIPC.ts    # Log/complete event subscription hooks (return cleanups)
│   │   └── index.html
│   └── shared/                    # Shared types + pure logic (no runtime deps, renderer-safe)
│       └── src/
│           ├── ipc-types.ts       # IPCChannel enum + request/response types
│           ├── ui-schema.ts       # UISchema contract (analyzer → renderer)
│           ├── command-builder.ts # resolveExecution/shellEscape — single source of command truth
│           ├── discovery-input.ts # parseGitHubRepositoryInput / classifyDiscoveryInput
│           ├── capability-dump.ts, finder-types.ts, tool-recommendations.ts
│           └── index.ts           # Barrel export
├── docker/                        # Test Dockerfiles (ffmpeg, imagemagick)
├── schemas/examples/              # Bundled example schemas (ffmpeg, imagemagick)
└── docs/screenshot.png            # README image placeholder
```

## Chunk Status

| Chunk | Description | Status |
|-------|-------------|--------|
| 1 | Electron shell + Docker manager | **COMPLETE** |
| 2 | UI schema spec + dynamic renderer | **COMPLETE** |
| 3 | Static CLI introspection (argparse/click/help) | **COMPLETE** |
| 4 | LLM-powered UI generation (Codex API) | **COMPLETE** |
| 5 | Project browser + auto-setup | **COMPLETE** |
| 6 | Polish, error handling, UX | **COMPLETE** |
| 7 | Standalone DMG + Docker-free native execution | **COMPLETE** |
| 8+ | Tool chaining / pipelines (future) | NOT STARTED |

## Key Commands

```bash
# Install all dependencies (run once)
npm install

# Dev mode — builds shared+main, starts Vite dev server + Electron
npm run dev

# Production build (all packages)
npm run build

# Package as distributable DMG (Mac)
npm run package:mac        # builds both arm64 + x64 DMGs → dist-electron/

# Package for Linux
npm run package:linux      # builds AppImage + deb → dist-electron/

# After editing packages/main TypeScript in dev, rebuild main and restart:
npm run build -w packages/main
# Then Ctrl-C and re-run npm run dev (or restart Electron only)
```

> **Note:** Hot reload only applies to the renderer (Vite HMR). Changes to `packages/main` require a rebuild + Electron restart.
> **Bundling:** The main process is bundled with esbuild (see `packages/main/build.mjs`). All dependencies including dockerode are inlined — no `node_modules` shipped in the packaged app.

## Conventions

- All source in TypeScript, strict mode
- Use `async/await` everywhere, no raw promises
- IPC between main/renderer uses typed channels (see `shared/ipc-types.ts`)
- Docker interactions go through `packages/main/src/docker/DockerManager.ts`
- UI schema is the contract between analyzer and renderer — never bypass it
- Error messages should be human-readable, not stack traces
- Every module exports from an `index.ts` barrel file

## Security Invariants (do not regress)

- Schemas from any source (LLM, registry, renderer) are **untrusted input**. New ingestion paths must run `SchemaValidator.validate()` + `findDangerousWorkflowIds()` before persisting; execution paths must re-validate.
- Step ids must satisfy `STEP_ID_PATTERN`; anything derived from a renderer-supplied project id must go through a prefix-checked path helper (`resolveProjectDataPath`, `getProjectDir`, …) — never raw `path.join` with user input.
- API keys never cross the IPC boundary in plaintext — extend `maskConfigSecrets` if new secret fields are added.
- Renderer event subscriptions always return cleanup functions and effects use them (see `useIPC.ts`).
- Adversarial-input regression tests live beside the guards: `SchemaValidator.security.test.ts`, `binding-guard.test.ts`, `HistoryStore.security.test.ts`. Add matching tests for any new guard.

## Architecture Decisions Made in Chunk 1

### IPC pattern
- `ipcMain.handle` for all request/response (renderer awaits result)
- `webContents.send` for streaming events: `EXEC_LOG` and `EXEC_COMPLETE`
- All channel names in the `IPCChannel` enum in `shared/ipc-types.ts`
- Renderer subscribes via `window.electronAPI.on.log(cb)` and `on.complete(cb)` — both return cleanup functions for use in `useEffect`

### Path resolution
- Renderer passes relative paths (e.g. `'docker/ffmpeg-test.Dockerfile'`)
- Main process resolves them with `path.resolve(app.getAppPath(), relativePath)`
- `app.getAppPath()` returns the project root because `"main": "packages/main/dist/index.js"` is in the root `package.json`

### Docker build context
- Context = project root; `src` = `[dockerfileRelative]` (only the Dockerfile is sent in the build tar, sufficient since the ffmpeg Dockerfile has no COPY instructions)
- Image existence is checked before building — skips rebuild if tag already exists
- Build progress events are forwarded to the renderer as `EXEC_LOG` messages

### File I/O
- `inputFiles?: string[]` in `ExecRunRequest` — renderer passes host file paths; main copies them into a temp dir mounted as `/input` (read-only)
- Output dir is a fresh temp dir per run, mounted as `/output` (read-write)
- Input temp dir is cleaned up after run; output dir is kept so user can open files
- Containers run with `NetworkMode: 'none'` (no internet) after image build

### Security

Security model — these invariants were established in a full security review and must be preserved:

- **Window:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Deny-by-default `setPermissionRequestHandler` on both the main window and embedded web views. All Node/Electron APIs accessed exclusively via `contextBridge` in preload.
- **Untrusted schemas:** Anything that becomes a command — LLM output, registry templates, renderer-supplied workflows — is treated as hostile input. `SchemaValidator.validate()` enforces structure and step-id charset (`STEP_ID_PATTERN`: `[A-Za-z0-9_-]{1,64}`); `findDangerousWorkflowIds()` blocks persistence of dangerous shell constructs; `EXEC_SCHEMA_RUN` re-validates at the execution boundary and requires an explicit native-dialog confirmation before running risky workflows.
- **Path safety:** Every path derived from a renderer-supplied id goes through prefix-checked helpers (`resolveProjectDataPath`, `ProjectManager.getProjectDir`, `HistoryStore.historyPath`, `InstallStateStore.pathFor`, `ProjectCloner.assertInsideProjectsDir`). Step ids reaching executors are re-checked by `executor/binding-guard.ts`. Docker build paths from the renderer are confined by `resolveBuildPath`.
- **Secrets:** API keys are encrypted at rest with safeStorage (`encryptedSecrets` bundle) and **never returned over IPC** — `CONFIG_GET` masks them; the renderer only sees previews/booleans.
- **Shell execution:** argv-first everywhere; shell-mode values are POSIX-escaped via `shellEscape`; host paths substituted into pre-escaped scripts are quote-escaped inside `NativeExecutor.rewriteExecution`.
- **Web apps:** npm lifecycle scripts run only after an explicit consent dialog listing them; embedded web views load loopback http(s) URLs only.
- **Installs:** install/update/remove serialize per project (`withProjectLock`); native installs support cancel + timeout; non-interactive `sudo apt-get` was deliberately removed.

See `CHANGELOG.md` → "Security hardening" for the full rationale behind each rule.

## Important Patterns

### IPC (Main ↔ Renderer)
```typescript
// shared/ipc-types.ts defines all channels and message shapes
// main/ipc/handlers.ts has ipcMain.handle registrations
// renderer uses useLogEvents() / useCompleteEvent() hooks from hooks/useIPC.ts
// window.electronAPI type is declared in renderer/src/electron.d.ts
```

### UI Schema
The UI schema (see `shared/ui-schema.ts`) is the central contract. The analyzer produces it, the renderer consumes it. Never couple them directly. (Used from Chunk 2 onwards.)

### Docker Volumes
- Input files: mounted read-only at `/input/` in container
- Output files: mounted at `/output/` in container
- Both map to temp dirs on host managed by `DockerManager`

## Environment

- **App data:** stored in `~/Library/Application Support/CLUI/` (macOS) via `app.getPath('userData')`
  - Config: `config.json` (API keys stored encrypted as `encryptedSecrets` via safeStorage; file is 0600)
  - Project schemas/metadata: `projects/{key}/`
  - First launch migrates old `~/.gui-bridge/` data automatically and deletes the legacy plaintext config
- **Anthropic API key:** entered via the in-app setup screen (saved to userData config)
- **Docker:** optional — app falls back to Homebrew/pip/npm/cargo for known tools (apt/sudo deliberately unsupported)
- **Node:** >= 20
- **Platform:** macOS first (Darwin), then Linux, then Windows

### Tests

```bash
npm test -w packages/main   # vitest; adversarial-input security tests live beside the guards
```

## Shared skill routing

Before non-trivial work, use the global `skill-router` to check the central skills catalog and this project’s instructions. Suggest `project-context` when decisions should persist across sessions, `clarify-first` for consequential ambiguity, and `wayfinder` for large, foggy efforts.
