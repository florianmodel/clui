# Release hardening review — 2026-09-10

This note records the requested release hardening and validation in the current working tree. Local fixes and the documented Windows recipes are verified. Public macOS distribution still requires signing and notarization.

## Implemented

- Schema execution now validates and resolves the workflow before entering the executor path.
- Native execution and schema runs with renderer-selected host paths require one main-process consent dialog. The dialog shows the complete resolved command and labels input paths as `Read` and the output directory as `Write`.
- The sender and top-level frame are checked before the dialog and again after it resolves. Cancellation, dialog failure, malformed resolution, and a replaced frame clear the active execution state before any copy, Docker mount, or process spawn.
- Legacy `exec:run` is disabled, preventing renderer-controlled Docker commands, mounts, and environment values from reaching Docker. Legacy unmanaged `file:copy` is also disabled.
- Docker build, execution, cancellation, and file-copy IPC handlers require the live CLUI main frame.
- Confirmed GitHub dispatch rejections become terminal failures. Ambiguous dispatch timeouts preserve the job identity, cancellation waits for GitHub confirmation, and late status responses cannot overwrite terminal results. New pre-dispatch records recover safely; legacy records conservatively reconnect to potentially active runs.

## Evidence

- `npm test -w packages/main`: 181 tests passed, including adversarial schema, binding, history, export, source-build, and IPC security tests.
- `npm test -w packages/renderer`: 5 tests passed.
- `npm run build`: TypeScript checks, renderer production bundle, and main-process bundle passed.
- Focused consent tests cover accepted and canceled dialogs, full command/read/write detail, dialog errors, and frame replacement after an async dialog.
- Recipe revision 2 passed actual Windows builds and fixtures for both yt-dlp and fzf. Both final executable hashes match their manifests. [Run links, source commits, and hashes](../windows-builds.md#live-validation--2026-09-10).
- Final `npm audit --json`: zero vulnerabilities. The obsolete nested Electron 34 dependency was removed; Electron 43.1.0 is the sole runtime. Compatible transitive updates and Vitest/coverage 4.1.11 remove the reported advisories while retaining Node 20 test support.
- Lint: zero errors, 14 existing warnings. `git diff --check` passed.
- Final unsigned arm64 and x64 DMGs were built with publishing disabled. `npm run package:validate` checks both app bundles, identities, versions, icons, ASAR entries, renderer assets, and analyzer resources against the current build. It rejected the earlier stale bundles and passed after rebuilding.
- The packaged arm64 app launched, displayed Windows export, fetched live yt-dlp metadata, downloaded the release, and saved it through the native save dialog. The saved `/private/tmp/clui-packaged-export.exe` matched the published SHA-256 `66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a`; this final saved-file check completed on 2026-09-11. The Windows binary was not executed on macOS.

## Packaged artifacts

| File | SHA-256 |
| --- | --- |
| `dist-electron/CLUI-2.0.0-arm64.dmg` | `94feeeb74b18a3da488a3372fa531854c17320d1fe16b398659b86fec7fff3e1` |
| `dist-electron/CLUI-2.0.0.dmg` | `5a5cc1d4a280eb6de415fda6ef7863000735fb36e551ec18a6a4a8d053e00deb` |

## Pending release checks

- Windows evidence covers the documented source commits and fixtures; it does not establish universal Windows repository support.
- Release signing and notarization remain pending. The Intel bundle was built and statically validated; the interactive packaged-app smoke used arm64 on this Mac. Linux distribution was not tested in this release-hardening pass.

## Signing

This Mac reported zero valid code-signing identities. Unsigned packages can be built and inspected here, but a public macOS release still requires a Developer ID Application identity and notarization credentials. The installed electron-builder supports `CSC_NAME` for identity selection and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` for notarization. Supply credentials through the release environment, never source control, then rebuild with `npm run package:mac -- --publish never` and verify the resulting signatures and notarization ticket.
