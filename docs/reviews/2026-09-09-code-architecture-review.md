# CLUI code and architecture review

Date: 2026-09-09

## Scope and baseline

This review covers execution security, the GitHub repository lifecycle, Electron main-process lifecycle, typed IPC boundary, renderer state flow, web-app process ownership, modularity, and test coverage. Three Luna subagents reviewed independent areas; the parent checked the findings and consolidated this report.

Baseline commands run by the parent at review time:

- `npm run build`: passes.
- Main-process test suite: 138 tests across 19 files: passes.
- Lint: 14 warnings, 0 errors.

Findings were established through source inspection, the existing build/test/lint commands, and a pure schema-validator probe. No live Electron session, packaged app, Docker Desktop session, or Windows runtime was exercised. This is a focused review, not a comprehensive penetration test or dependency vulnerability audit.

## Strengths

`ProjectManager` has a coherent installation pipeline: clone, detect, registry lookup, build or native install, CLI analysis, schema generation, verification, and persistence. Per-project locking in `packages/main/src/projects/ProjectManager.ts:74-88` serializes install, update, and remove operations and prevents the most obvious same-project races.

The shared IPC types provide a discoverable contract between main and renderer. Renderer event subscriptions generally return cleanup functions, and the simple-mode navigation uses sequence tokens when loading projects so a slower response for project A cannot replace a newer selection of project B.

The web view has explicit attach, resize, and detach paths. The install pipeline also records support tier and verification results alongside project metadata, which gives the GitHub-to-executable path a useful user-facing compatibility model.

## Findings

### P1: arbitrary native interpreter execution bypasses confirmation

`EXEC_SCHEMA_RUN` accepts the renderer's workflow, selects native execution from project metadata at `packages/main/src/ipc/handlers.ts:650-659`, validates its structure at `:669-676`, and shows confirmation only when `findDangerousWorkflowIds()` matches at `:691-692`. That detector is a command-string denylist in `packages/main/src/analyzer/SchemaValidator.ts:3-4`, not a restriction to the installed tool or its supported capabilities. For an installed native project, a workflow with `execute: { executable: 'node', args: ['-e', 'console.log(123)'] }` passes validation with no warnings and no dangerous IDs. The same interpreter interface can execute arbitrary host code with the user's permissions. An untrusted generated schema or compromised renderer can therefore escape the intended powerful-command approval policy.

Evidence: bundled only `SchemaValidator.ts` into `/tmp` and called both validation methods against that harmless schema; result was `{ warnings: [], dangerousIds: [] }`. The workflow itself was not executed. `NativeExecutor` directly spawns the requested executable; it is not constrained by `meta.nativeBinary`.

Bind executions to a main-owned approved tool/capability policy and persisted workflow identity. Treat arbitrary interpreter flags and shell scripts as explicit capabilities requiring consent or isolation. A longer regex denylist is insufficient. Add adversarial tests at the IPC-to-executor boundary, including renderer workflow substitution and interpreter inline code.

### P1: legacy execution IPC exposes arbitrary host bind mounts

`EXEC_RUN` uses renderer-supplied `outputDir` at `packages/main/src/ipc/handlers.ts:497` and `inputDir` at `:509-510`, then forwards the renderer's image and command to Docker at `:525-529`. `DockerManager.runCommand()` binds these paths directly as read-only input and read-write output at `packages/main/src/docker/DockerManager.ts:172-174`. The channel remains exposed through preload at `packages/main/src/preload.ts:247`.

A compromised renderer can choose a locally available image and mount host directories accessible to Docker, then read their contents or modify files through the writable output mount. `NetworkMode: none` does not prevent those writes. This requires a running Docker daemon and host paths permitted by Docker Desktop's sharing configuration; it is not a demonstrated container escape. No attack container was executed in this review.

Remove unused low-level execution IPC or replace arbitrary image/command/path inputs with main-owned tool IDs and file grants. Restrict output to freshly created job-owned directories. Add handler tests proving external output paths are rejected before Docker is called.

### P1: file-copy IPC allows unapproved host-file overwrite

`FILE_COPY` directly calls `fs.copyFileSync(req.src, req.dest)` at `packages/main/src/ipc/handlers.ts:600-601`. Both paths come from the renderer, and the exposed preload method at `packages/main/src/preload.ts:285` requires no main-owned record of a picker selection. A compromised renderer can copy any file readable by the Electron process over a user-writable destination, independently of Docker or workflow confirmation. The handler does not prove that the user approved either path. This is a static trust-boundary finding; no sensitive file was accessed or overwritten.

Combine save selection and copying in one main-owned operation, or issue scoped, expiring file grants bound to a specific operation. Add regression tests for an unselected destination and stale grants. Do not treat TypeScript request types as runtime authorization.

### P2: web-app shutdown kills only the npm wrapper

`WebAppRuntime.launch()` starts `npm run ...` in `packages/main/src/web/WebAppRuntime.ts:68-79`, while `stop()` calls `running.process.kill()` in `:91-96`. The framework dev server is a child of npm and may survive after the wrapper exits. A user who leaves a web-app screen, uninstalls the project, or closes the app can therefore leave a local server running and retain its port and resources.

Use process-group ownership on Unix and the corresponding job/process-tree mechanism on Windows. Add tests that assert descendants are terminated and that the running map is cleared after both normal exit and cancellation.

### P2: Docker health monitoring is stopped permanently after a macOS window close

The monitor starts once in `packages/main/src/index.ts:146-153`. `window-all-closed` stops it at `:160-163`, but the macOS `activate` handler only recreates the window at `:155-157`. Reopening CLUI after closing its last window therefore leaves the new renderer without subsequent Docker status events.

Make monitor ownership app-scoped, or restart it in the activation path before creating the window.

### P2: web-app servers can remain unowned when the macOS window closes

`projectManager.stopAllWebApps()` is registered for `before-quit` in `packages/main/src/ipc/handlers.ts:369`. On macOS, closing the last window does not quit the app, so the server remains active with no visible window. This compounds the process-tree problem above.

Stop web apps when the last window closes, or explicitly track them as app-level background services and expose that state to the user.

### P2: setup completion can be inferred from output before process success

For web-app setup commands with a success pattern, `WebAppRuntime.runToCompletion()` arms a five-second timer when matching output arrives at `packages/main/src/web/WebAppRuntime.ts:169-182`. That timer terminates the process and resolves successfully without requiring an exit code of zero. A command that prints a success-looking line and then hangs or fails later can be classified as successful.

Prefer waiting for a clean exit, with a separate bounded grace period only for known wrapper processes. If a log-based escape hatch is necessary, record that it was used and surface it in verification.

## Architecture gaps

### Persisted install state is not reconciled at startup

`InstallStateStore` persists progress and failures in `packages/main/src/projects/InstallStateStore.ts:6-41`, but `ProjectManager.listInstalled()` only returns directories with readable `meta.json` at `packages/main/src/projects/ProjectManager.ts:518-528`. A crash during clone, build, or analysis can leave an install-state file that is never surfaced to the user and cannot be resumed from the UI.

Add startup reconciliation for orphaned or stale install states and expose an explicit interrupted/retry state. This is an architecture gap rather than a claim that every interrupted install currently corrupts data.

### Renderer lifecycle coverage is missing

There are main-process tests but no renderer test files. The renderer contains the install state machine, project navigation, streamed IPC event filtering, cancellation, and web-view attach/unmount behavior. Add component and contract tests for stale project responses, unmount during install or web-view attachment, duplicate run prevention, cancellation, and completion events arriving after navigation.

### IPC registration is too centralized for the lifecycle complexity

`packages/main/src/ipc/handlers.ts` owns project lifecycle, web views, execution, files, finder, voice, configuration, and notifications in one registration module of roughly 1,700 lines. It also owns mutable active-run and active-web-view state. This makes teardown and channel ownership hard to reason about and makes focused lifecycle tests expensive.

Split registration by domain and inject lifecycle services. Keep the handler layer responsible for request validation, response mapping, and event forwarding; keep operation state, cancellation, and teardown inside the relevant service.

## Recommended lifecycle plan

Prioritize the native execution-policy finding before expanding code-execution features. Preserve the existing schema contract, typed IPC, encrypted/masked config, Docker isolation, and per-project locks. Refactor incrementally around lifecycle ownership; a framework rewrite is not warranted by the findings.

1. Define a persisted project operation state machine covering discovery, cloning, detection, installation/build, analysis, generation, verification, ready, failed, and interrupted states. Persist an operation ID and last progress event for startup recovery.
2. Store an explicit execution target on project metadata: Docker image or native binary, analyzer command, commit SHA, execution mode, and verification report. Keep detection, installation, schema generation, and execution routing behind separate services.
3. Give every long-running operation an owned cancellation token and lifecycle owner. The renderer should be able to reconnect to progress for a background install or receive a deterministic interrupted state after restart.
4. Treat web execution as its own process lifecycle with readiness, process-group shutdown, and cleanup on screen exit, last-window close, uninstall, and app quit.
5. Split IPC registration into domain modules and add renderer contract tests before expanding the GitHub-to-executable feature set.
