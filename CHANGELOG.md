# Changelog

## Unreleased

Removed Transcribe, Windows export and GitHub source builds to keep CLUI focused on local file jobs.

### Project review fixes

- Files and folders whose names contain `output`, `$$` or `$&` work. Paths are put into a command in one pass, so a file name can no longer change the command.
- Jobs have no fixed time limit any more: only 30 minutes without any output stops one. Setup test runs keep their short limits.
- A settings file that cannot be read is never overwritten, and a damaged one is kept as `config.json.damaged-<time>`.
- Sealed runs can no longer read the clipboard, stop other programs, or (with internet access) use other programs' local sockets.
- Linux and Windows have no sandbox, so jobs CLUI did not write itself ask before each run there. The powerful-command check also recognizes inline scripts, `find -delete`, pipes into a shell and commands given by path or in quotes.
- Tasks from a project folder (install, start, build) run that project's own code outside the sandbox. CLUI's main process now asks first, once per task until CLUI quits, and shows the script.
- Every window request is checked for its sender in one place.
- File details no longer need Apple's developer tools. Docker builds find Docker when CLUI is opened from Finder.
- Quitting stops runs, folder tasks, installs and web apps. Docker's status keeps updating after the window is closed and reopened.
- Electron 43.10.1. Packaged apps cannot be started as plain Node.js and load only their own, checked code. Signed releases keep library validation on.

### Languages and a new icon

- CLUI speaks the computer's language by default: English, German, French, Spanish, Portuguese, Italian, Turkish, Russian, Arabic (right to left), Simplified Chinese, Japanese and Korean. Settings → Language changes it.
- The voice assistant greets and talks in the same language, and switches only when the person clearly speaks another one.
- New black-and-white icon: the command-line prompt whose cursor has become a person.
- Development runs no longer show "Electron": the local Electron bundle gets its own id (`com.clui.app.dev`), so the Dock no longer names it after other Electron apps; About box and microphone prompt say CLUI. The microphone is asked for once more under the new id.

### Voice assistant, after first use

- Made pages open inside CLUI instead of the browser, in a sealed view (no network, no access to CLUI; files only through the system's own open and save dialogs). "Open in browser" is still there.
- The plan card is written in the language the assistant speaks.
- The assistant finishes its sentence before handing over, can be interrupted by speaking or tapping, and waits longer through a thinking pause (1.6 s instead of 0.9 s).
- Finding a way to do something now shows one recommendation in the person's words; other options sit behind "Other ways to do it". Setup screens describe the goal, not the tool.
- Only one CLUI runs at a time; opening it again brings the window forward.
- The voice ring has a livelier animation.

### Sealed runs

- **Every native run is sealed on macOS**, not only setup test runs. A job can read only the files you chose (through private copies; chosen folders are read in place, but never written), its tool's own folders, and system folders. It writes only into its own private folder; CLUI then copies the new files to the folder you picked, never overwriting. It runs with a private home and temp folder, so tools cannot read or change anything else in your home folder.
- **No internet unless the job needs it.** A job may use the network only when its saved definition says so (`"network": true` in its `execute` block; the AI sets it for jobs that download or upload). Jobs saved before this change count as needing the internet when they ask for a web address. The setting is read from the saved job in the main process: a run request, an automatic repair, or a saved fix can never switch it on. **Details** under a job's button says when a job can use the internet.
- Where the macOS sandbox is unavailable (Linux, Windows), runs behave as before.
- Known limits: tools installed with `pip install --user` may not find their packages in a sealed run, because the run's home folder is private. CLUI's own downloads, uv-installed Python tools, Node tools, and Homebrew tools are not affected. Docker runs are unchanged (always without network).

### Review fixes before merging

- The setup test sandbox can no longer get other apps to act for it: `open` and the Apple Events scripting tools are blocked, and sandboxed runs may no longer write anywhere in the shared temp folder.
- A tool that is only slow to start is no longer reinstalled before a run.
- Embedded web apps cannot be redirected to a site outside this machine.
- Opening a file from CLUI refuses apps, scripts and other executables; saving a setup from the window now applies the same powerful-command check as other saves; two quick clicks can no longer start two runs.
- A damaged local key file is kept aside instead of being overwritten.
- Added CI: build (with type-checks) and both test suites on macOS for every pull request.

### No more repeated password prompts

- On Mac builds that are not signed with an Apple Developer ID (development runs and today's packaged builds), macOS asked for the login password on every launch, because it cannot remember Keychain access for such apps. API keys are now encrypted with a key file in CLUI's own data folder on those builds, so there is no prompt. The existing keys are moved over the first time the app starts, which asks for the password one last time.
- Trade-off: on unsigned builds another program running as the same user could read the keys. Developer-ID-signed builds keep using the Keychain, which does not prompt for a properly signed app.
- A stored key bundle that cannot be read (for example, the prompt was dismissed) is no longer overwritten when an unrelated setting is saved.

### Made for you

- When you ask for something new to be made (for example a page with a confetti animation) and agree to the plan, CLUI now makes it: a single self-contained page, opened in your browser when it is ready.
- Everything made is kept under **Made for you** in the sidebar, where it can be opened again, shown in its folder, or moved to the Trash. Files live in `<userData>/creations/`.
- Made pages cannot use the network: a content security policy placed ahead of the generated content allows inline code only. Only a plan the conversation already showed can be built, and the page is checked for completeness and size before it is saved.
- Made pages that work on your own files let you choose or drop the files on the page and save the result with a download; files never leave the computer.
- Not yet: results of tool runs are not listed here.

### Voice assistant (first version)

- The app now opens on a voice screen: tap the circle, say what you need, and the assistant asks short non-technical questions, then proposes a plan. Saying "yes" or pressing **Go ahead** hands tool-shaped requests to the existing find-and-install flow. Requests the AI handles itself (explain a letter, check notes, draft a reply) are carried out: CLUI asks for the files in its own window, saying they will be sent to OpenRouter, then shows the answer with **Copy** and keeps it under **Made for you**. Text, Word-type documents (macOS), PDFs and pictures can be read, at most 5 files.
- Hands-free: the end of each sentence is detected locally, and talking over the assistant interrupts it. One OpenAI audio model (`openai/gpt-audio-mini`, through OpenRouter) hears the recording and answers in speech; the plan is then read from the transcript by the configured OpenRouter model. If the audio model fails, the conversation continues with speech-to-text, the chat model, and text-to-speech. An OpenRouter key is required. Audio is sent to OpenRouter; nothing is processed locally.
- The assistant never refuses a request as too big: things that would have to be built are planned under a "build" route (see **Made for you**). Broken or cut-off model replies are never shown or read aloud.
- The microphone is the only device permission the app grants, for audio only and only to its own window.

### Tools without Docker or Homebrew

- **App-managed tools.** CLUI now downloads yt-dlp, pandoc, and ripgrep itself into `<userData>/tools/` on macOS (arm64, x64) and Linux x64. Every download is pinned to an exact URL, size, and SHA-256; redirects are restricted to GitHub's asset hosts; archives are never unpacked to disk (only the one binary is extracted, in memory); and a file is installed only after the checksum and a Mach-O/ELF check pass.
- **Python tools without Python.** VisiData is installed through a pinned `uv` that CLUI downloads itself. uv fetches its own Python and keeps everything under `<userData>/tools/_uv`; nothing is installed into the system Python or the home directory. The package version is pinned; its dependencies are resolved at install time.
- **Node tools without Node.** CLUI downloads a pinned Node.js (26.14.0 LTS, official nodejs.org builds; size and SHA-256 from the release's signed `SHASUMS256.txt`) and installs Node-based tools with its npm into `<userData>/tools/_node`, at an exact version. npm runs with a private home, CLUI's own empty npm config files, an allowlisted environment, and lifecycle scripts off (`--ignore-scripts`), so installing never runs code from the package; only pure-JavaScript tools are added. The first one is **SVGO** (optimize SVG files): it works entirely on local files, needs no network, and has no native add-ons. Only `node` and npm are taken out of the Node.js archive, in memory, with every path checked before anything is written. The package version is pinned; its dependencies are resolved at install time.
- **Native-first installs.** Known tools now use an already-installed binary, then CLUI's own download, then Homebrew/pip/npm/cargo, and only then Docker. Community-template installs follow the same order instead of always building an image. A canceled download stops the install rather than falling through to another route.
- **Tool lookup.** Native runs, CLI analysis, and install checks search the managed tools folder and the extended system path (Homebrew and version-manager locations), so tools are found when the app is launched from Finder.
- The setup screen no longer requires Docker or a package manager on platforms where managed tools are available.

### OpenRouter

- Added OpenRouter as a third AI provider, pre-selected on the setup screen, with a configurable model (default `openai/gpt-6-luna`). The key is encrypted and masked like the other provider keys; the model name is validated in the main process and the endpoint URL is fixed there.
- Selecting a provider that already has a saved key in Simple settings now makes it the active provider.

### Windows executable export

- Added a Windows export screen, accessible without an AI key or Docker setup. Supported upstream releases currently include yt-dlp's `.exe` and ripgrep's portable ZIP.
- Added bounded downloads, upstream SHA-256 comparison, static Windows x64 checks, ZIP path/size checks, persisted job history, cancellation, and native-dialog saves with provenance manifests. Exported binaries are never executed locally.
- Added a user-owned GitHub Actions source-build pilot for pinned yt-dlp and fzf commits. It includes a fixed workflow, encrypted token settings, native dispatch confirmation, status/cancellation, and restart reconciliation. Final artifacts are published only after the workflow's Windows fixture job. Recipe revision 2 passed live Windows builds and fixtures for both documented source commits.
- Added main-process security/lifecycle regression tests and a renderer test suite for export responses and source-build polling.

### Security hardening

- **Schema execution gates.** Step ids are validated against a safe charset (`[A-Za-z0-9_-]{1,64}`) in `SchemaValidator` and re-checked at the executor boundary, closing a path-traversal vector where a hostile schema id could escape the `/input` sandbox directories. A new `findDangerousWorkflowIds()` check blocks persistence of AI-generated or refined schemas containing dangerous shell constructs (previously warnings only).
- **Registry validation.** Community-registry templates are now run through the same schema validation and dangerous-construct gate as LLM output before being written to disk; invalid hits fall through to local generation instead of installing unverified commands.
- **Per-run confirmation for powerful shell commands.** `exec:schema-run` re-validates every workflow at the execution boundary and shows a native warning dialog listing the exact command before running workflows that contain destructive or networked shell constructs.
- **Host execution consent.** Every native workflow and every schema execution using renderer-selected input/output paths now requires one main-process dialog showing the complete resolved command and separate read/write paths. Cancellation, dialog errors, malformed resolution, and replaced renderer frames clear the active slot before any executor copy, mount, or spawn.
- **Legacy IPC lockdown.** The low-level `exec:run` channel that accepted arbitrary Docker commands, mounts, and environment values is disabled, as is unmanaged `file:copy`; security-sensitive IPC also rejects guest frames and stale windows.
- **Consent gate for web-app installs.** Installing a detected web application now requires an explicit dialog listing the repository npm scripts that will run with user permissions; declining aborts the installation.
- **Path safety.** `HistoryStore` now resolves history files through prefix-checked project ids in the canonical userData projects directory (previously raw renderer-supplied ids could traverse anywhere, and data was written to the legacy `~/.gui-bridge` tree). Docker image build paths from the renderer are confined to the app root and projects directory.
- **Secret handling.** `config:get` masks API keys to short previews so plaintext key material never crosses the IPC boundary; legacy plaintext `~/.gui-bridge/config.json` is deleted after migration and migrated configs are restricted to owner-only permissions immediately.
- **Shell quoting hardening.** Host paths substituted into pre-escaped native shell scripts are quote-escaped, so paths containing apostrophes can no longer terminate quoting and execute trailing input.
- **Embedded web view restrictions.** Attached web applications may only load loopback http(s) URLs (`127.0.0.1`/localhost), with deny-by-default permission prompts.
- **Window hardening.** Renderer windows now run with `sandbox: true` and deny-by-default permission request handlers.
- **Process robustness.** Per-project locks serialize install/update/remove operations; native package-manager installs gained cancellation and a 15-minute timeout; the non-interactive `sudo apt-get` install path was removed; containers gained a PID limit to blunt fork bombs; hung health-check timers are cleaned up.
- **Smaller fixes.** Finder-mode node script whitelist no longer accepts shell metacharacters; error log written owner-only (it contains resolved command lines); voice transcription enforces media file types and a 2 GB size cap; spawned processes receive an allowlisted environment; update checks distinguish "up to date" from "could not check"; fixed renderer async races in install completion, project opening, discovery search, run listener cleanup, and web-view attach/detach ordering.

### CLUI 2.0 — Curated-first

- Repositioned CLUI around task-oriented local file tools while retaining arbitrary GitHub repositories as an explicitly Experimental capability.
- Added persisted Verified, Compatible, Experimental, and Needs-attention support tiers.
- Added post-generation executable preflight, workflow consistency checks, shell-risk checks, and verification reports.
- Added durable installation checkpoints, classified failures, and retry/resume behavior.
- Added informed confirmation before installing or running experimental workflows.
- Reduced environment-variable exposure for native and folder command execution.
- Added verification and installation-state regression tests and restored a working ESLint setup.

### Added

- Extended Simple mode Finder with first-class file support: users can now choose single files, see recent files, inspect file context in plain language, edit safe Finder-style details, and open or install matching tools directly from the file screen.
- Added friendly file metadata editing for macOS in Finder mode, including tags, locked state, and per-file extension visibility.
- Added read-only technical metadata panels for Spotlight details and extended attributes, plus guided-tool launch handoff that can prefill a selected file when a tool has one obvious file input.
