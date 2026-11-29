# CLUI

**Powerful local file tools, without the command line.**

CLUI presents proven open-source file tools as small, task-oriented apps. Choose a job such as compressing a video or resizing photos, select your files, and run it locally. Advanced users can still try arbitrary GitHub CLI projects in Experimental mode.

### Support levels

- **Verified** — curated CLUI template with passing representative fixtures and local compatibility checks.
- **Compatible** — known installation recipe and verified generated workflows.
- **Experimental** — arbitrary GitHub project with an AI-generated adapter and basic preflight checks.
- **Needs attention** — installation or verification failed; execution requires an explicit warning.

![CLUI screenshot placeholder](docs/screenshot.png)

---

## How it works

1. **Describe the job** — say what you want to do with your files.
2. **Choose a trusted capability** — CLUI prioritizes curated and compatible tools.
3. **Use a guided mini-app** — select files, choose simple options, and get local output.
4. **Experiment when needed** — advanced users can ask CLUI to adapt another GitHub repository.

Every tool runs locally — inside an isolated Docker container by default, or natively via Homebrew/pip/npm for known tools when Docker is unavailable.

---

## Security & privacy

CLUI runs third-party code on your machine, so it is built defense-first:

- **Container isolation** — tools run in Docker containers with no network (`NetworkMode: none`), memory/CPU caps, a process limit, and auto-cleanup.
- **Schema validation gates** — AI-generated and community-registry interfaces are structurally validated before use; step identifiers are restricted to a safe charset so they can never escape their sandbox directories.
- **Execution consent** — every native workflow and every workflow that reads or writes renderer-selected host paths requires a main-process confirmation showing the complete resolved command and separate read/write paths. Powerful shell constructs receive the same confirmation; cancellation happens before any copy, mount, or process spawn. Legacy low-level Docker execution and unmanaged file-copy IPC entry points are disabled.
- **Consent for repository scripts** — installing a detected web app runs its npm scripts on your machine only after you approve them in a warning dialog that lists exactly what will run.
- **Secrets stay local and masked** — API keys are encrypted via the macOS Keychain (safeStorage) and never returned to the UI in plaintext; settings screens only ever see masked previews. Nothing is sent to any server other than Anthropic/OpenAI and GitHub's public API.
- **Loopback-only embedding** — embedded local web apps may only load from `127.0.0.1`; all external links open in your browser instead.
- **Sandboxed renderer** — Electron renderer runs with `contextIsolation`, `sandbox`, deny-by-default permission prompts, and a typed IPC surface; filesystem-touching project ids and paths are prefix-checked against CLUI's data directory.

---

## Features

- **Windows executable export** — open **Windows export** to download supported upstream Windows x64 releases (yt-dlp and ripgrep), inspect their hashes and file formats, and save the executable or portable ZIP. No Docker or AI key is needed. Files are never run by this feature.
- **Source builds on your GitHub account (pilot)** — save CLUI’s fixed workflow into a dedicated GitHub Actions repository, configure a scoped token, and build an exact yt-dlp or fzf commit on Windows. Track/cancel the run in CLUI and download its final ZIP from GitHub. See [Windows build setup](docs/windows-builds.md). Both recipes have passed Windows fixtures for documented source commits; this is not a universal repository compiler.
- **AI-generated UI** — Claude reads the tool's `--help` output and README to generate form-based workflows with the right input types (file pickers, dropdowns, sliders, toggles)
- **Finder mode** — choose a folder or a single file and CLUI explains what it sees, offers safe actions, and suggests matching tools in plain language
- **New Use Case** — describe a new task in plain language and AI adds a new workflow tab on the fly
- **Improve UI** — give feedback and Claude regenerates the interface to match your needs
- **AI repo recommendation** — describe what you want to do ("merge PDFs", "compress videos") and get curated GitHub suggestions
- **Auto-fix** — if a command fails, AI diagnoses the error and suggests a corrected command
- **Dark / light mode** — clean neutral design, no distractions
- **Output panel** — live stdout/stderr stream with progress detection and copy-to-clipboard

---

## Requirements

- **macOS** (Linux/Windows support planned)
- **Docker Desktop** — recommended; known tools fall back to Homebrew/pip/npm when Docker is unavailable
- **Anthropic API key** — for UI generation and AI features ([get one here](https://console.anthropic.com))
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

On first launch, open **Settings** and enter your Anthropic API key.

### Install a tool

1. Click **Add New Tool** in the sidebar
2. Search for any CLI project (e.g. "ffmpeg", "imagemagick", "yt-dlp")
3. Click **Install** — the app clones the repo and builds a Docker image
4. Once installed, click **Generate UI** — AI inspects the CLI and creates a workflow interface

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
│   │   ├── voice/         # Local transcription client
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
npm test --workspace=packages/main   # 138 unit tests (vitest), incl. security regression tests
npm test --workspace=packages/renderer  # export UI and polling regression tests
```

---

## License

MIT
