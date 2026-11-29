# CLUI implementation history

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

## Windows executable export (2026-09-09)

- `packages/main/src/artifacts/` owns release selection, bounded download, static PE/ZIP validation, and persisted export jobs. This is separate from `ProjectManager` and executors: never run an export locally.
- `packages/main/src/builds/` owns the optional user-owned Actions pilot, encrypted token settings, and the bundled fixed workflow. Source recipes are restricted to yt-dlp and fzf. The workflow runs Windows fixtures before publishing the final artifact; recipe revision 2 passed live Windows builds and fixtures for the source commits recorded in [Windows source builds](windows-builds.md). Other commits remain unverified.
- Export/build IPC lives in `ipc/export-handlers.ts` and `ipc/source-build-handlers.ts`; only the current main frame can invoke it. Save destinations come from native dialogs, and renderer requests identify main-owned candidates/jobs, not paths or download URLs.
- Source build tokens are stored separately with safeStorage and fail closed without secure storage. Never expose them through config IPC or send them to the Windows runner.
- `npm test -w packages/renderer` runs the focused export UI suite. User setup is documented in [Windows source builds](windows-builds.md).
