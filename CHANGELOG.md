# Changelog

## Unreleased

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
