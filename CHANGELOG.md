# Changelog

## Unreleased

### Security hardening

- **Schema execution gates.** Step ids are validated against a safe charset (`[A-Za-z0-9_-]{1,64}`) in `SchemaValidator` and re-checked at the executor boundary, closing a path-traversal vector where a hostile schema id could escape the `/input` sandbox directories. A new `findDangerousWorkflowIds()` check blocks persistence of AI-generated or refined schemas containing dangerous shell constructs (previously warnings only).
- **Registry validation.** Community-registry templates are now run through the same schema validation and dangerous-construct gate as LLM output before being written to disk; invalid hits fall through to local generation instead of installing unverified commands.
- **Per-run confirmation for powerful shell commands.** `exec:schema-run` re-validates every workflow at the execution boundary and shows a native warning dialog listing the exact command before running workflows that contain destructive or networked shell constructs.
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
