# CLUI

**Powerful local file tools, without the command line.**

CLUI presents proven open-source file tools as small, task-oriented apps. Choose a job such as compressing a video or resizing photos, select your files, and run it locally. Advanced users can still try arbitrary GitHub CLI projects in Experimental mode.

### Support levels

- **Verified** — every available built-in job passed a local sample test, or a registry template has matching revision and fixture evidence plus local checks.
- **Compatible** — preflight passed, with limited or unavailable sample evidence.
- **Experimental** — arbitrary GitHub project with an AI-generated adapter and basic preflight checks.
- **Needs attention** — installation or verification failed; execution requires an explicit warning.

![CLUI screenshot placeholder](docs/screenshot.png)

---

## How it works

1. **Describe the job** — say what you want to do with your files.
2. **Choose a trusted capability** — CLUI prioritizes curated and compatible tools.
3. **Use a guided mini-app** — select files, choose simple options, and get local output.
4. **Experiment when needed** — advanced users can ask CLUI to adapt another GitHub repository.

CLUI runs tools on your machine. Known tools are installed by CLUI itself where it can (pinned downloads, and Python and Node tools through its own uv and Node.js), otherwise through Homebrew/pip/npm, and only then in a Docker container. On macOS every native run is sealed (see below). Installed local jobs that need neither a download nor network access can run offline. Jobs that fetch web content, install or update tools, and connected AI features require internet access.

---

## Security & privacy

CLUI runs third-party code on your machine, so it is built defense-first:

- **Sealed native runs (macOS)** — every run can read only the files you chose, its tool, and system folders; it writes only into its own private folder (results are then copied to your folder, never overwriting) and has a private home folder. It has no internet unless the job is saved as needing it.
- **Pinned tool installs** — tools CLUI installs itself are pinned to exact versions and checksums; Node tools are installed with lifecycle scripts off, inside CLUI's own folder.
- **Container isolation** — tools run in Docker containers with no network (`NetworkMode: none`), memory/CPU caps, a process limit, and auto-cleanup.
- **Schema validation gates** — AI-generated and community-registry interfaces are structurally validated before use; step identifiers are restricted to a safe charset so they can never escape their sandbox directories.
- **Execution consent** — a job runs when you click its button; the exact command and the files it reads and writes are one click away under Details. Workflows with powerful shell commands ask once more in a separate confirmation.
- **Consent for repository scripts** — installing a detected web app runs its npm scripts on your machine only after you approve them in a warning dialog that lists exactly what will run.
- **Encrypted API keys** — CLUI uses the OS credential store on Windows, Linux, and Developer ID-signed macOS builds. Other macOS builds use a private local encryption key file. Settings show masked key previews.
- **Connected features** — tool discovery and installation contact GitHub, tool download hosts, or package registries as needed. AI features send requests to your configured provider (Anthropic, OpenAI, or OpenRouter), including tool help and project documentation when generating a job screen. Voice requests and files you explicitly choose for an assistant task go to OpenRouter.
- **Workflow planning** — OpenAI and the default OpenRouter connection use GPT-6.1 Terra for tool discovery, job generation and repair. If the model is unavailable (HTTP 404 or 503), CLUI retries once with GPT-6 Luna. An explicit OpenRouter model overrides this choice. Voice chat keeps its separate default. Local catalog matches still work without AI. Choose “Find alternatives with AI” to check other options. A search can use two billable AI requests. CLUI sends the task description to the provider, searches GitHub with short model-generated keywords and checks up to five public READMEs and project descriptions for supporting text. CLUI checks that the quotes exist. This evidence can be incomplete or misinterpreted. Only setup can test a job locally.
- **AI repair** — manually requesting repair sends a redacted command template and a short list of recognized errors to the AI provider. Resolved commands, form values, and raw tool output stay local. Automatic repair during setup or after a failed job is off by default and can be enabled in Settings.
- **Local reliability counts** — `reliability.json` in the app data folder contains aggregate setup, run and save outcomes. It stays on this computer and contains no filenames, commands, timestamps or identifiers.
- **Local diagnostics** — CLUI keeps up to 500 minimized error records with timestamps, categories, and recognized failure signals or numeric exit codes. You can choose whether to include a recent excerpt in a feedback email draft.
- **Local web apps** — CLUI supports standalone npm web apps with a recognized start script. Projects requiring multiple services need a separate setup.
- **Loopback-only embedding** — embedded local web apps may only load from `127.0.0.1`; all external links open in your browser instead.
- **Sandboxed renderer** — Electron renderer runs with `contextIsolation`, `sandbox`, deny-by-default permission prompts, and a typed IPC surface; filesystem-touching project ids and paths are prefix-checked against CLUI's data directory.

---

## Features

- **AI-generated UI** — Claude reads the tool's `--help` output and README to generate form-based workflows with the right input types (file pickers, dropdowns, sliders, toggles)
- **Finder mode** — choose a folder or a single file and CLUI explains what it sees, offers safe actions, and suggests matching tools in plain language
- **New Use Case** — describe a new task in plain language and AI adds a new workflow tab on the fly
- **Improve UI** — give feedback and Claude regenerates the interface to match your needs
- **AI repo recommendation** — describe what you want to do ("merge PDFs", "compress videos") and get curated GitHub suggestions
- **AI repair** — request a suggested correction when a job fails, or enable automatic repair in Settings
- **Dark / light mode** — clean neutral design, no distractions
- **Output panel** — live stdout/stderr stream with progress detection and copy-to-clipboard

---

## Requirements

- **macOS** (Linux/Windows support planned)
- **Docker Desktop** — optional; only needed for tools CLUI cannot install itself or through Homebrew/pip/npm
- **Optional AI connection** — connect Anthropic, OpenAI, or OpenRouter to use AI features.
- Node.js ≥ 20 (for development only)

---

## Getting started

### Run from source

```bash
# 1. Clone
git clone https://github.com/florianmodel/clui.git
cd clui

# 2. Install dependencies
npm install

# 3. Start
npm run dev
```

To use AI features, connect a provider in **Settings**.

### Set up and run a job

1. Enter a task on the home screen. Try “convert DOCX to Markdown”, “merge two PDFs” or “compress video”.
2. Choose **Set it up**, or **Start** for an installed tool. CLUI includes 44 [built-in jobs](packages/shared/src/job-catalog.ts) across seven tools. Exact matches can use a locally installed tool without Git, a community template or an AI key. First-time downloads still require internet.
3. Choose the files, review the destination and run the job. CLUI checks expected files before saving. For nested results, it keeps the directory structure together in a fresh folder.
4. If saving stops, use **Retry saving** or **Save somewhere else…** in the same window. CLUI retains the unsaved files for up to 30 minutes. Discarding them leaves previously delivered files intact. Closing or reloading the window ends recovery.

A failed replacement keeps the working setup. After a successful replacement, choose **Restore previous installation** in the tool menu to switch back. This restores CLUI's project files and any retained Docker image. System packages and tools shared across projects keep their installed versions.

### Inspect a file or folder

1. Click **Finder** in the sidebar
2. Choose either **Choose folder…** or **Choose file…**
3. Let CLUI explain what it found in plain language
4. For folders, use the main suggested action or open a matching tool
5. For files, edit safe Finder-style details like tags, locked state, and file extension visibility, then open a matching tool if needed

---

## Example tools that work well

| Tool | What it does |
|------|-------------|
| [FFmpeg](https://github.com/FFmpeg/FFmpeg) | Video/audio conversion |
| [ImageMagick](https://github.com/ImageMagick/ImageMagick) | Image processing |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Video downloader |
| [Pandoc](https://github.com/jgm/pandoc) | Document conversion |
| [ExifTool](https://github.com/exiftool/exiftool) | Metadata editor |

Any tool that has a `--help` flag or argparse/click-based CLI is a good candidate.

---

## Architecture

```
clui/
├── packages/
│   ├── main/          # Electron main process (Node.js)
│   │   ├── analyzer/      # CLI introspection + LLM UI generation + schema validation
│   │   ├── config/        # Encrypted settings storage
│   │   ├── docker/        # Container lifecycle (dockerode)
│   │   ├── executor/      # Docker/native execution + command building
│   │   ├── finder/        # Folder/file inspection mode
│   │   ├── github/        # Search + validated cloning
│   │   ├── ipc/           # IPC handlers
│   │   ├── native/        # Known-tool installs (brew/pip/npm/cargo)
│   │   ├── projects/      # Install pipeline, history, verification
│   │   ├── registry/      # Community template lookup (validated)
│   │   └── web/           # Local web-app detection + runtime
│   ├── renderer/      # React UI (Vite)
│   │   └── components/  # SimpleMode (guided flow), DynamicGUI, ProjectBrowser…
│   └── shared/        # TypeScript types + pure command-building logic
└── docker/            # Test Dockerfiles
```

- **Main process** — manages Docker, runs analysis, handles all file system and network access
- **Renderer** — pure React UI, communicates with main via typed IPC channels
- **Containers** — run with `NetworkMode: none`, auto-removed after exit, isolated from host

---

## Tech stack

- [Electron](https://electronjs.org) — desktop shell
- [React](https://react.dev) + [Vite](https://vitejs.dev) — UI
- [dockerode](https://github.com/apocas/dockerode) — Docker API client
- [Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript) — AI features (claude-haiku-4-5)
- TypeScript throughout, npm workspaces monorepo

---

## Development

```bash
npm run dev          # Start Electron + Vite dev server
npm run build        # Production build

# After editing packages/main:
npm run build -w packages/main   # Rebuild main
# Then restart Electron

# Tests
npm test --workspace=packages/main   # includes security regression tests
npm test --workspace=packages/renderer  # renderer regression tests
npm run test:benchmark                 # benchmark validator tests
```

---

## License

MIT
