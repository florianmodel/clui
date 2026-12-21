# CLUI — AGENTS.md

> Codex reads this file automatically at session start. Keep it updated.

## What is this project?

**CLUI** is an Electron desktop app for running local file tools through small graphical workflows. See [README.md](README.md) for the supported tools and the Experimental workflow for trying GitHub CLI projects.

## Security Invariants (do not regress)

- Schemas from any source (LLM, registry, renderer) are **untrusted input**. New ingestion paths must run `SchemaValidator.validate()` + `findDangerousWorkflowIds()` before persisting; execution paths must re-validate.
- Step ids must satisfy `STEP_ID_PATTERN`; anything derived from a renderer-supplied project id must go through a prefix-checked path helper (`resolveProjectDataPath`, `getProjectDir`, …) — never raw `path.join` with user input.
- API keys are encrypted at rest by `config/SecretVault.ts`: the OS credential store (safeStorage) on Windows, Linux, and Developer-ID-signed Mac builds; a local AES-256-GCM key file (`secret.key`, 0600) on Mac builds that are unpackaged or not Developer-ID signed, because macOS asks for the login password on every launch for such apps. Do not move signed builds to the local key, and do not add Keychain reads to startup paths.
- API keys never cross the IPC boundary in plaintext — add new secret fields to `SECRET_CONFIG_FIELDS` in `config/llm-config.ts` (drives both encryption and masking).
- LLM providers: Anthropic, OpenAI, OpenRouter (`OpenAIClient.forOpenRouter`). Endpoint URLs are main-owned constants; the only renderer-supplied routing value is the OpenRouter model slug, validated by `OPENROUTER_MODEL_PATTERN`.
- Codex planning runs through OpenAI Responses or the default OpenRouter workflow model. Keep voice routing separate. ToolPlanner searches GitHub with bounded technical keywords, checks public repository descriptions and README excerpts and only accepts indexes into validated candidates. The model has no shell or file tools. Recommendations never authorize setup or execution.
- Security-sensitive IPC (Docker build, execution, cancellation, and file operations) must verify the current window's top-level main frame; guest frames and stale windows are rejected.
- `EXEC_RUN` and `FILE_COPY` are legacy escape hatches and must remain disabled. Schema execution is the only execution boundary.
- Run consent (owner decision, 2026-11-30: one click, no separate modal): clicking a job's own button in the main window is the consent for an ordinary run. Under that button the renderer shows `EXEC_PREVIEW` — main's resolution of the exact command plus read/write paths, the same resolution `EXEC_SCHEMA_RUN` uses — behind a quiet "Details". Workflows matching `findDangerousWorkflowIds`, and native runs without a sandbox (Linux, Windows) of a job that is not an unchanged built-in one (`runNeedsConsent`), still require the main-owned consent sheet (`ipc/ConsentSheet.ts`: scripts off, deny-all CSP, own session, escaped content, fixed buttons). Trade-off: a compromised renderer could start an ordinary (non-dangerous, validated) run without a click; renderer isolation (contextIsolation, sandbox, CSP, main-frame checks) is what protects that. Re-check the sender, clear active state on cancellation or errors before any copy, mount, or spawn. Runs write into a private folder; only their new files are copied to the chosen folder, never overwriting (`executor/output-delivery.ts`).
- Folder tasks (`FOLDER_RUN`, `finder/FolderActionRunner.ts`) are the one execution path outside schemas and outside the sandbox: they run a chosen project's own `npm`/`python`/`cargo` commands. Commands come only from `FolderContextService`, never from the renderer, and the consent sheet names the folder, command and script; the answer is kept in memory per exact task.
- Register window channels only through `windowOnlyIpc` (never `ipcMain.handle` directly in `ipc/handlers.ts` or its area files); check the sender again after anything awaited before a side effect.
- Host paths go into a command only through `NativeExecutor.rewriteExecution`, in one pass; never search text that already contains a host path.
- Whatever starts a child process must be stopped by the shutdown function `registerIpcHandlers` returns (`will-quit`, at most 3 seconds).
- Built-in jobs live in `shared/src/job-catalog.ts`. Preserve exact request direction, sample coverage and main-owned tool recipes. Verify edits through `saveEditedSchema`. Installation publication retains one restorable setup in `.previous`.
- Both preview and run use `compileExecution`. Pass the job and inputs to executors so output checks run before delivery. Only a declared stdout report may explicitly opt out of promised file checks.
- Run lifecycle: `RunSession` owns one abort signal from preflight through delivery. Failed commands publish nothing. `EXEC_RETRY_SAVE` only retries outstanding results retained by main for the original frame and run id, never renderer-supplied source paths. Regression tests must clean up only test-created temporary roots, never paths derived from tool output.
- Automatic AI repair is opt-in. Only send redacted templates and recognized diagnostic categories. Keep raw commands, form values and tool output out of saved diagnostics and feedback.
- Self-healing paths stay inside the same boundaries:
  - **Setup test runs.** `projects/SmokeTester.ts` tries each newly set-up or re-made job once on a sample file (`projects/SampleFiles.ts`), without asking, but only inside the macOS sandbox (see "Sealed runs"; always without network, skipping jobs that need it). Where the sandbox is unavailable, jobs stay untested.
  - **Repaired jobs.** They come from `analyzer/WorkflowRepair.ts` and must pass `SchemaValidator.validate` + `findDangerousWorkflowIds` before they are tested, saved or run.
  - **Saved fixes.** A fixed job saved from the renderer (`SCHEMA_SAVE_FIXED_JOB`) replaces only `execute` of an existing job and is re-validated (`projects/FixedJob.ts`).
  - **Tool repair.** `projects/ToolDoctor.ts` reinstalls only through the tool's original main-owned recipe; it never runs commands from the renderer or the LLM.
  - **General fixes only.** No fix may special-case a tool or file format by name.
- `FILE_OPEN` hands only documents and plain folders to the system (`isSafeToOpen` in `ipc/security.ts`): apps, scripts, installers, link files and executables are refused, so opening a file never becomes a way to run code. The single exception is Docker Desktop, started from Settings.
- Sealed runs (`executor/sandbox-profile.ts`, `executor/NativeExecutor.ts`): on macOS every native run goes through `sandbox-exec`. File contents are readable only from `SYSTEM_READ_ROOTS`, the run's own folders (private input copies, private output, scratch `HOME`/`TMPDIR`/working folder), chosen folder inputs, the managed tools folder, and tool folders derived from PATH by `toolReadRoots` (a PATH folder plus its package manager's code folders such as `lib`/`share` — not `share` inside the home folder, which holds other apps' data — never the whole parent and never the home folder or anything above it). Writes go only to the run's own folders (never the shared `$TMPDIR`); LaunchServices, Apple Events and the scripting tools (`osascript`, `open`, `automator`, `shortcuts`) are denied; delivery into the chosen folder stays in `executor/output-delivery.ts`, outside the sandbox. Signals reach only the run's own processes and the clipboard service is denied. Network is denied (and even with it, other programs' unix sockets, such as Docker's) unless the saved job sets `execute.network: true`, or, for jobs saved before that field, asks for a web address (`workflowNeedsNetwork`). The flag is read from the stored job in main, never from the renderer's run request, and only when the run's `execute` is exactly the stored one (a changed command runs offline); fixes (`FixedJob`, `WorkflowRepair`) keep the stored value, and a setup saved from the window (`SCHEMA_SAVE`) gets each job's stored value pinned explicitly (`pinNetworkToStored`; new jobs offline), so none of them can switch it on. Where `sandbox-exec` is unavailable (Linux, Windows) runs proceed unsealed and the result says `sandboxed: false`. Do not add tool-name exceptions to the profile, and do not make the home folder readable.
- Renderer event subscriptions always return cleanup functions and effects use them (see `useIPC.ts`).
- Voice assistant (`packages/main/src/assistant/`, `ipc/assistant-handlers.ts`): the OpenRouter key, system prompt, and conversation history stay in the main process; the renderer sends microphone audio and gets text plus speech back. Renderer requests go through `parseTurnRequest`; model replies go through `parseAssistantReply` (known fields only, bounded strings). A plan never runs anything on the computer: a "tool" plan only pre-fills the existing find-and-install flow, a "build" plan only writes one web page (below), and an "assistant" plan only reads files and writes one answer page (below). The first mic tap starts a silent session. A spoken "yes" counts only for the exact revision shown before speech began. Use the audio transcript as display text or synthesize the displayed text. Generation can be canceled and is rechecked before saving.
- Made pages (`packages/main/src/creations/`, "Made for you"): `ASSISTANT_BUILD` takes a session id and immutable plan id only — the description comes from the main-owned conversation, and only a "build" plan that conversation already showed can be built. The model's page is untrusted: it goes through `prepareCreationPage` (one complete document, size cap, `CREATION_CSP` placed ahead of all model content — inline code only, no network, no form posts) before `CreationStore` writes it to `<userData>/creations/<uuid>/`. Open, show, and remove take an id checked against `CREATION_ID_PATTERN`; paths are never accepted from the renderer. Made pages are shown inside the CLUI window only through `creations/CreationView.ts` (`CREATIONS_ATTACH`/`_BOUNDS`/`_DETACH`, id only, main-frame sender): a `WebContentsView` with sandbox, context isolation, no preload, no Node, its own `persist:clui-creation-<id>` session with deny-all permissions, every request except the page itself, `data:` and `blob:` cancelled, navigation pinned to the page (http(s) links go to the system browser), downloads through a save dialog, and bounds clamped to the window. Do not loosen `CREATION_CSP`, give the view a preload, share the app's session, or load made pages in the app's own frame.
- Assistant tasks (`ASSISTANT_DO`): like `ASSISTANT_BUILD`, a session id and matching plan id only, and only for an "assistant" plan the conversation already showed. Files come only from main's own open dialog (never from the renderer or the model) and go through `readTaskFiles` (known kinds only, symlinks judged by target, count/size/text caps; Word-type documents converted by `/usr/bin/textutil`). The dialog says the files are sent to OpenRouter. The answer is untrusted text: `renderAnswerPage` escapes all of it, and the page then goes through `prepareCreationPage` like any made page.
- The permission handler stays deny-by-default. The single exception is `isMicrophoneRequestFromApp`: audio only, the app window's main frame only. Do not widen it to video, screen capture, sub-frames, or embedded web views.
- Managed tools (`packages/main/src/tools/`): every download is pinned in `ManagedToolRegistry` (exact URL, size, SHA-256) — never resolve "latest", never accept a URL, version, or hash from the renderer. Download hosts are allowlisted in `ToolDownloader` (GitHub's release hosts and nodejs.org). Archives are never unpacked to disk; only the one matching binary is written, to a path built from main-owned constants. The single exception is the pinned Node.js runtime (`NodeToolInstaller.installRuntime`): only `bin/node` and the regular files under `lib/node_modules/npm/` are taken out of it, in memory, through `extractTarFiles` (no links, devices or directories; every destination checked by `assertSafeRelativePath` and again against the staging folder), written into a staging folder, and renamed into place after all checks. A file reaches its final path only after checksum and executable-format checks pass. Python tools are installed only through the pinned `uv` (`PythonToolInstaller`) at an exact package version, with every uv directory under `<userData>/tools/_uv`, managed Python only, and an allowlisted environment; their dependencies are resolved by uv and are not individually pinned. Node tools are installed only through the pinned Node.js and its own npm (`NodeToolInstaller`) at an exact package version, into `<userData>/tools/_node` with a fake `HOME`, CLUI-owned empty user and global npmrc files, an allowlisted environment, and lifecycle scripts off (`--ignore-scripts`: an install never runs package code; only pure-JavaScript tools without native addons are added). Their dependencies are resolved by npm and are not individually pinned. The command on PATH is a launcher CLUI writes, which starts the package's own script with the pinned node by absolute path; node itself is never put on PATH. Runs of managed tools still go through the native consent dialog.
- Adversarial-input regression tests live beside the guards: `SchemaValidator.security.test.ts`, `binding-guard.test.ts`, `HistoryStore.security.test.ts`, `tools/__tests__/ManagedToolStore.security.test.ts`, `tools/__tests__/PythonToolInstaller.test.ts`, `tools/__tests__/NodeToolInstaller.test.ts`, `executor/__tests__/sandbox.test.ts`, `assistant/__tests__/VoiceAssistant.security.test.ts`, `creations/__tests__/CreationStore.security.test.ts`, `config/__tests__/SecretVault.security.test.ts`, `assistant/__tests__/AssistantTask.security.test.ts`, `creations/__tests__/CreationView.security.test.ts`, `ipc/ConsentSheet.test.ts`. Add matching tests for any new guard.

## Verify by change

- For schema, IPC, or runtime changes, run `npm test -w packages/main`. For renderer changes, run `npm test -w packages/renderer`.
- For catalog or benchmark changes, run `npm run test:benchmark` and the packaged fixture gate in [RELEASING.md](RELEASING.md).
- For packaging changes, run `npm run build` and the target package command below. Verify the package with the workflow in [RELEASING.md](RELEASING.md).

## Tech Stack

- **App shell:** Electron (TypeScript) — Mac first, then Linux/Windows
- **Frontend:** React + TypeScript (inside Electron renderer)
- **Backend services:** Node.js/TypeScript (Electron main process)
- **Containerization:** Docker (via dockerode) — optional; falls back to Homebrew/pip/npm/cargo
- **CLI analysis:** LLM-powered (OpenAI Responses, OpenRouter or Anthropic SDK)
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
│   │       ├── assistant/                # Voice assistant via OpenRouter: one audio-in/audio-out model, plan read from the transcript; STT → chat → TTS as fallback
│   │       ├── creations/CreationStore.ts # Pages made for the person: prepareCreationPage (CSP lock-down) + <userData>/creations/<uuid>/
│   │       ├── config/
│   │       │   ├── ConfigManager.ts      # Encrypted secrets bundle ("encryptedSecrets"), atomic 0600 writes, backend migration
│   │       │   ├── SecretVault.ts        # Keychain vs local-key encryption; shouldUseKeychain (Developer ID check)
│   │       │   └── llm-config.ts         # SECRET_CONFIG_FIELDS, maskConfigSecrets, sanitizeConfigUpdate (provider + OpenRouter model slug)
│   │       ├── docker/
│   │       │   ├── DockerManager.ts      # dockerode wrapper; NetworkMode none, Memory/CPU/PidsLimit caps
│   │       │   ├── ImageBuilder.ts, DockerHealthMonitor.ts
│   │       ├── errors/GUIBridgeError.ts
│   │       ├── executor/
│   │       │   ├── IExecutor.ts, ExecutorRouter.ts, ExecutorBridge.ts
│   │       │   ├── DockerExecutor.ts, NativeExecutor.ts
│   │       │   ├── binding-guard.ts      # Execution-boundary step-id backstop
│   │       │   └── sandbox-profile.ts    # Seatbelt profile for sealed native runs (reads, writes, network)
│   │       ├── finder/                   # Finder mode: Folder/FileContextService, FolderActionRunner, recents
│   │       ├── github/
│   │       │   ├── GitHubClient.ts       # api.github.com search + exact-repo lookup
│   │       │   └── ProjectCloner.ts      # Validated clone into projects dir (assertInsideProjectsDir)
│   │       ├── ipc/handlers.ts           # Composition root: registers *-handlers.ts by area (shared state in context.ts), returns shutdown
│   │       ├── native/
│   │       │   ├── KnownToolRegistry.ts  # Known tools with brew/pip/npm install cmds
│   │       │   └── NativeInstallManager.ts # brew/pip/npm/cargo installs (cancel + timeout, no sudo apt)
│   │       ├── projects/
│   │       │   ├── ProjectManager.ts     # Install pipeline, per-project lock, verify-before-write
│   │       │   ├── ProjectLocks.ts, InstallationPublisher.ts, ProjectUpdates.ts, NativeRuntime.ts  # Parts of ProjectManager
│   │       │   ├── install-mode.ts       # chooseInstallMode: known tools native-first, Docker as fallback
│   │       │   ├── InstallStateStore.ts, HistoryStore.ts, WorkflowVerifier.ts
│   │       ├── registry/TemplateRegistry.ts  # Community schema lookup (validated before use)
│   │       ├── runtime/SystemPath.ts     # PATH resolution + allowlisted child env
│   │       ├── tools/                    # App-managed tool downloads (no Homebrew/Docker needed)
│   │       │   ├── ManagedToolRegistry.ts  # Pinned binaries (yt-dlp, pandoc, ripgrep), pinned uv + Node.js, pinned Python (visidata, pdf2docx) and Node (svgo) tool versions
│   │       │   ├── ToolDownloader.ts       # Bounded, host-allowlisted, checksum-verified download
│   │       │   ├── ToolArchive.ts          # In-memory single-binary extraction + Mach-O/ELF check
│   │       │   ├── ManagedToolStore.ts     # <userData>/tools/<name>/<version>/<binary>, atomic install, cancel
│   │       │   ├── PythonToolInstaller.ts  # Python tools via the pinned uv, isolated under <userData>/tools/_uv
│   │       │   └── NodeToolInstaller.ts    # Node tools via the pinned Node.js + npm, isolated under <userData>/tools/_node
│   │       └── web/
│   │           ├── WebAppDetector.ts     # package.json heuristics → WebAppDefinition
│   │           └── WebAppRuntime.ts      # npm ci/install + dev-server lifecycle (consent required upstream)
│   ├── renderer/                  # React UI (Vite)
│   │   ├── src/
│   │   │   ├── App.tsx            # Classic two-panel layout + onboarding/settings wiring
│   │   │   ├── electron.d.ts      # window.electronAPI types
│   │   │   ├── components/
│   │   │   │   ├── SimpleMode/    # Default UX: Sidebar + screens/
│   │   │   │   │   ├── SimpleApp.tsx         # Screen state machine (sequenced navigation)
│   │   │   │   │   ├── things.ts             # "Your things" list model (jobs, made pages)
│   │   │   │   │   ├── components/           # Sidebar, SimpleSettings, ConnectAIDialog, VoiceOrb…
│   │   │   │   │   └── screens/              # Home, Assistant, Discovery, Installing, Compatibility,
│   │   │   │   │                             # WebApp, GuidedForm, ResultScreen, Finder*
│   │   │   │   ├── ui/            # Shared primitives (Button, Dialog, Disclosure, LogBox, …) + ui.css
│   │   │   │   ├── DynamicGUI/    # Schema-driven classic UI (WorkflowPanel, StepRenderer, inputs/)
│   │   │   │   ├── ProjectBrowser/, SchemaReview/, AnalysisProgress/, Settings/, Onboarding/, Setup/
│   │   │   │   └── common/        # Shared small components
│   │   │   ├── voice/             # UtteranceDetector (pause detection) + useVoiceConversation (mic, playback, interruption)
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
- User-visible text in Simple mode goes through `useT()` / `t()` (`packages/renderer/src/i18n/`): English source in `i18n/messages/<area>.ts`, every language in `APP_LANGUAGES` (`shared/src/languages.ts`) required by the type, same `{placeholders}`, plural keys `_one`/`_other`/… with `{count}` (`tests/i18n.test.tsx` checks). The language setting is `config.language` (`system` = the computer's); the voice assistant reads it in main (`language.ts`, `withLanguage`). Text from the main process or the model is not translated in the renderer.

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
- **Execution IPC:** The main process accepts only top-level main-frame requests for security-sensitive channels. Legacy low-level `EXEC_RUN` and unmanaged `FILE_COPY` are disabled. Schema execution: an ordinary run starts from the job's own button (exact command under Details via `EXEC_PREVIEW`); powerful-shell workflows need the main-owned consent sheet, with the sender revalidated after it and before executor work.
- **Untrusted schemas:** Anything that becomes a command — LLM output, registry templates, renderer-supplied workflows — is treated as hostile input. `SchemaValidator.validate()` enforces structure and step-id charset (`STEP_ID_PATTERN`: `[A-Za-z0-9_-]{1,64}`); `findDangerousWorkflowIds()` blocks persistence of dangerous shell constructs; `EXEC_SCHEMA_RUN` re-validates at the execution boundary and requires an explicit native-dialog confirmation before running risky workflows.
- **Path safety:** Every path derived from a renderer-supplied id goes through prefix-checked helpers (`resolveProjectDataPath`, `ProjectManager.getProjectDir`, `HistoryStore.historyPath`, `InstallStateStore.pathFor`, `ProjectCloner.assertInsideProjectsDir`). Step ids reaching executors are re-checked by `executor/binding-guard.ts`. Docker build paths from the renderer are confined by `resolveBuildPath`.
- **Secrets:** API keys are encrypted at rest (`encryptedSecrets` bundle; safeStorage, or a local key file on Mac builds without a Developer ID signature — see `SecretVault`) and **never returned over IPC** — `CONFIG_GET` masks them; the renderer only sees previews/booleans.
- **Shell execution:** argv-first everywhere; shell-mode values are POSIX-escaped via `shellEscape`; host paths substituted into pre-escaped scripts are quote-escaped inside `NativeExecutor.rewriteExecution`.
- **Web apps:** npm lifecycle scripts run only after an explicit consent dialog listing them; embedded web views load only the active loopback URL launched by main for that project.
- **Installs:** install/update/remove serialize per project (`withProjectLock`); native installs support cancel + timeout; non-interactive `sudo apt-get` was deliberately removed.

See `CHANGELOG.md` → "Security hardening" for the full rationale behind each rule.

## Important Patterns

### IPC (Main ↔ Renderer)
```typescript
// shared/ipc-types.ts defines all channels and message shapes
// main/ipc/*-handlers.ts register handlers through windowOnlyIpc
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
  - Config: `config.json` (API keys stored encrypted as `encryptedSecrets`; file is 0600). `secret.key` holds the local encryption key on unsigned Mac builds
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

## Project skills

Use these when they fit the task: [`tool-design`](.agents/skills/tool-design/SKILL.md), [`verification-before-completion`](.agents/skills/verification-before-completion/SKILL.md).

## Working rules

- Read the applicable instructions and relevant files before editing. Make related changes together.
- Preserve existing tests and assertions. Explain why a suspected stale test needs to change before editing it.
- Keep changes proportional to the task. Mention useful follow-up separately and obtain authorization before expanding scope.
- Treat corrections as steering on the current task unless the user clearly replaces or cancels it.
- When asked to update project context, use the smallest relevant file. Create scratch, memory, or report files only when the task needs them.
- Before finishing, review the diff for unintended changes and report what you verified.
