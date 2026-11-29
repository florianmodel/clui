# GitHub repository to Windows executable

Status: release MVP implemented, 2026-09-09; user-owned GitHub Actions source-build pilot implemented with mocked API tests. Recipe revision 2 passed live Windows builds and fixtures on 2026-09-10 for the commits recorded in `../windows-builds.md`.

Implementation record: the release registry currently supports yt-dlp's direct `.exe` and ripgrep's portable ZIP. Both passed real download, hash, and static format checks. ZIPs are validated in memory and saved intact rather than extracted. Export jobs, native save dialogs, provenance sidecars, and a setup-independent UI are included. The source-build pilot supports fixed yt-dlp and fzf recipes with an exported workflow and in-app dispatch/status/cancel; final source-build artifacts are downloaded through GitHub's run page rather than imported automatically into the local export store. [Setup and limitations](../windows-builds.md).

The user selected a user-owned Actions repository. Broad hosted builders, automatic remote-artifact import, and Windows app packaging remain separate work. The legacy execution and file-copy escape hatches were hardened in the follow-up release work; see `../reviews/2026-09-10-release-hardening.md`. This export path never reuses those endpoints or executes repository code locally.

Verification: production build passed; 168 main-process and 5 renderer tests passed. Lint reports the existing 14 warnings and no errors. An Electron smoke check successfully inspected, downloaded, and saved yt-dlp through the native save dialog; the saved file hash matched the published release digest. The exported workflow parses as YAML. That initial session did not dispatch source builds. Follow-up live Windows validation on 2026-09-10 passed for both registered source recipes; see [the run evidence](../windows-builds.md#live-validation--2026-09-10).

## Confirmed target and proposed scope

CLUI will export a Windows x64 command-line executable from a repository selected in the macOS app. The first release prefers an upstream GitHub release asset and only falls back to a registered source-build recipe. This is an export operation: the resulting Windows binary is downloaded or produced for the user to retrieve. CLUI will not attempt to run that binary on macOS, add it to the native executor/router, or wrap it in a GUI.

The user confirmed Windows `.exe` output for supported repositories, preferring existing releases. Windows x64, CLI-only support, and macOS as the initial export host are proposed defaults. The release-only MVP must say “Get Windows executable”; source compilation becomes available in the later build phase. An `.exe` can still be a command-line program; this feature does not make its interface graphical.

The first artifact formats are a direct `.exe` and a `.zip` containing a direct `.exe`. MSI installers, arbitrary archives, GUI applications, universal “compile any GitHub repository” support, and cross-platform execution are out of scope.

## Why this is feasible, with limits

GitHub exposes release assets, browser download URLs, sizes, and optional SHA-256 digests through its releases API: <https://docs.github.com/en/rest/releases/releases>. A release-first path can therefore avoid executing repository code on the Mac.

The source-build path must be platform-aware. PyInstaller is explicitly not a cross-compiler; Windows output must be built on Windows: <https://pyinstaller.org/en/stable/>. Go can target `windows/amd64`, but cgo/native dependencies make a Windows build or test runner safer: <https://go.dev/wiki/WindowsCrossCompiling>. Rust’s MSVC target documentation says cross-compilation from a non-Windows host is unsupported: <https://doc.rust-lang.org/rustc/platform-support/windows-msvc.html>. Node SEA is still marked active development and currently embeds one CommonJS script, so it is deferred: <https://nodejs.org/download/release/v25.6.0/docs/api/single-executable-applications.html>.

## Proposed module contracts

`ArtifactExportService` is a new service owned by the main process and independent of `ProjectManager`’s installed-project pipeline. It accepts a validated GitHub owner/repository, target `{ os: 'windows', arch: 'x64' }`, and an export job id. It emits progress, supports cancellation, and returns an export record containing the local output path, source commit/tag, origin (`release` or `source-build`), artifact name, SHA-256, and verification state.

`ReleaseArtifactResolver` uses the existing `GitHubClient` conventions and fetches the latest non-draft, non-prerelease release. It selects only an allowlisted direct `.exe` or `.zip` asset for Windows x64, downloads with a size cap, verifies the API digest when present (or records that no digest was supplied), safely extracts a zip, and performs static PE/hash checks. Selection must be registry-driven when names or architectures are ambiguous; filenames alone must not establish support.

`SourceBuildPlanner` maps a repository to an explicit support entry. The entry declares language, exact commit input, build command, expected output, toolchain version, dependency/network requirements, and license policy. It must reject an unregistered or ambiguous repository instead of guessing a build command from `StackDetector` alone.

`ExportJobStore` persists job state under the existing project/path safety model. Suggested states are `queued`, `resolving-release`, `downloading`, `verifying`, `planning-build`, `awaiting-build`, `building`, `packaging`, `complete`, `canceled`, and `failed`. State includes bounded human-readable diagnostics and provenance; secrets and arbitrary command output do not cross IPC unmasked.

`WindowsBuildBackend` is an adapter with two implementations left open: a user-owned Windows/GitHub Actions workflow, or a CLUI-hosted build service. The adapter takes an exact commit and CLUI-generated recipe, returns a build artifact plus logs/provenance, and never accepts repository-controlled workflow instructions. GitHub-hosted runners support `windows-latest` via `runs-on`: <https://docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners>.

Suggested typed IPC: `EXPORT_INSPECT({ repository, target })` returns eligible candidates or an unsupported reason; `EXPORT_START({ candidateId })` returns a main-generated `jobId`; `EXPORT_GET({ jobId })`, `EXPORT_CANCEL({ jobId })`, and `EXPORT_SAVE({ jobId })` operate only on that job. `EXPORT_PROGRESS` events include job ID and sequence number. The save operation owns its native save dialog and atomic final copy; the renderer supplies neither arbitrary URLs nor source/destination paths. Extend `shared/ipc-types.ts`, `preload.ts`, and `renderer/electron.d.ts` together, with domain registration in a new `ipc/export-handlers.ts`.

Keep export jobs in a dedicated application-data subtree rather than directories enumerated as installed projects. Reuse the path-helper pattern with main-generated IDs, canonical containment, and no symlink following. Startup marks incomplete local jobs `interrupted`; remote builds reconcile against their stored run ID. A cancellation request remains `canceling` until the download or remote worker acknowledges termination. Duplicate start requests are idempotent.

## MVP: release-first export

1. Add `GitHubClient.getLatestRelease(owner, repo)` with typed release and asset data, using the existing timeout, API headers, and rate-limit handling.
2. Add `ReleaseArtifactResolver` and a project-scoped export directory using the existing prefix-checked path helpers.
3. Support registered repositories with direct Windows x64 `.exe` assets or `.zip` assets containing one expected `.exe`. Exclude MSI and ambiguous multi-binary archives.
4. Download, enforce size limits, hash, verify a supplied SHA-256 digest, safely extract, and statically validate the PE file and architecture. Run no downloaded binary on macOS.
5. Add typed IPC request/progress/result/cancel channels and a renderer flow that shows source release, asset, architecture, hash, and whether upstream supplied a digest. Keep artifact paths main-process-owned.
6. Save an export manifest beside the artifact, including repository and release identity, exact source/tag where available, asset URL/name, digest, output hash, license evidence, and `untested-on-windows` status.

Archive handling must preserve declared DLLs, data, and notices. A portable folder bundle must be exported as a ZIP rather than silently dropping dependencies to produce one `.exe`. Require a declared entrypoint; reject traversal, symlinks, Windows reserved/absolute paths, case collisions, and decompression bombs. Bound both compressed and expanded sizes and entry count. Permit only validated HTTPS GitHub asset redirects without forwarding credentials to another origin; reject private-network destinations and never fetch a renderer-supplied URL.

MVP acceptance criteria:

- A registered repository with a valid direct `.exe` release exports successfully from macOS without Docker, Python, Node, or Windows tooling.
- A registered repository with a valid `.zip` release exports exactly the declared executable and rejects path traversal, multiple ambiguous executables, wrong architecture, or over-limit archives.
- Draft, prerelease, missing, ambiguous, checksum-mismatched, and rate-limited releases produce actionable failure states and do not leave a falsely complete manifest.
- Cancellation stops an in-flight download and removes only the job’s partial output.
- Local tests cover release selection, digest verification, safe zip extraction, PE/header policy, path containment, state transitions, and IPC cancellation.

Local validation can label an artifact `untested-on-windows`; it must not claim that a Windows executable runs successfully. A later Windows CI smoke job is required for a stronger compatibility label.

## Source-build phase

Source builds begin only after the release-first path is stable and only for registered recipes.

Phase A supports Python projects with a CLUI-owned PyInstaller recipe and pure-Go projects with a declared `GOOS=windows GOARCH=amd64` recipe. Builds run on an ephemeral Windows x64 runner, check out an exact commit, use pinned toolchains/dependencies where feasible, emit a direct `.exe` (or a declared zip), and upload a hash plus build metadata. PyInstaller spec files are executable Python code, so any spec must be generated or reviewed by CLUI and treated as untrusted build input: <https://pyinstaller.org/en/stable/spec-files.html>.

Phase B adds Windows smoke validation in CI for representative commands and records that result in the manifest. The current `WorkflowVerifier` should not be described as providing this: its existing report is a compatibility/attestation result, not proof that a downloaded Windows artifact was executed on Windows.

Windows fixture infrastructure must precede shipping source-build support: Phase A artifacts must pass both a bounded version/help check and one meaningful input/output fixture on a clean Windows VM without the development toolchain installed. A successful compiler exit alone is not a successful export. Test failure, canceled runs, revoked credentials, and interrupted polling must never create a complete job. Do not imply byte-for-byte reproducibility solely from a pinned source commit; record dependency locks, toolchain versions, recipe revision, and artifact hash.

Node SEA and Rust MSVC are later candidates only after repository-specific fixtures demonstrate reliable packaging. Rust GNU cross-builds are not the default because the official target page documents weaker maintenance. Native dependencies, cgo, dynamic downloads, GUI-only projects, kernel/system installers, and projects requiring interactive credentials remain unsupported until separately designed.

Whether CLUI triggers a user-owned GitHub Actions workflow or calls a hosted build service is an open product and trust decision. A hosted service must have isolated ephemeral workers, no repository access to CLUI secrets, strict egress and resource limits, immutable commit inputs, artifact retention controls, and abuse/rate-limit handling. A user-owned workflow avoids CLUI operating arbitrary source code but requires setup and token permissions.

## Security and supply-chain rules

The release path should be the default because it avoids executing third-party source code locally. Release assets remain untrusted: hash verification, archive path containment, file-size limits, static format checks, and explicit provenance are required. A hash verifies integrity against its source of truth, not that the binary is safe.

The build path must use a fixed CLUI-controlled workflow and exact commit, with no signing keys, cloud credentials, or write-capable repository token exposed to the build. GitHub warns that untrusted content can become script injection and recommends avoiding privileged workflows that check out untrusted code: <https://docs.github.com/en/actions/concepts/security/script-injections> and <https://docs.github.com/en/actions/reference/security/secure-use?learn=getting_started>.

CLUI should preserve upstream signatures and report them when available. It should not Authenticode-sign a third-party executable as if it were CLUI’s own software. If CLUI later signs its own installer, that belongs in a protected Windows release pipeline; electron-builder documents Windows signing and platform-specific build constraints: <https://www.electron.build/docs/win/> and <https://www.electron.build/docs/features/multi-platform-build/>.

Repository visibility does not grant redistribution rights. Export support requires a license policy and preservation of LICENSE/NOTICE material for the repository and bundled dependencies. GitHub’s licensing guidance explains that an explicit license is what grants permission to use, modify, and distribute: <https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/adding-a-license-to-a-repository>.

## Sequencing and open decisions

1. Address execution-policy and lifecycle findings in the accompanying review before reusing those services for builds; define the supported-repository registry shape and Windows x64 artifact policy.
2. Implement and test release metadata, resolver, safe extraction, manifests, and job IPC.
3. Add the renderer export experience and clear `untested-on-windows` language.
4. Add Windows CI smoke coverage and promote only fixture-backed artifacts.
5. Add Python and pure-Go source-build recipes behind the same registry and job contract.
6. Decide user-owned Actions versus hosted isolated builders before implementing the source-build backend. Recommended pilot: an explicitly configured user-owned build repository with pinned CLUI workflow and ephemeral Windows runners; disclose account setup and compute usage before dispatch. A hosted service is a separate operational project.
7. Revisit Node SEA, Rust, MSI, signing, and additional architectures only with representative fixtures and explicit product approval.

Open decisions are the initial repository allowlist, maximum artifact/archive size, whether a release digest is mandatory for a `verified` label, exact PE parser/checker, artifact retention/export UX, and the ownership model for Windows source-build runners.

Suggested first implementation chunks: (1) shared contracts and job store, (2) release API and deterministic selection, (3) bounded download/extraction/static validation, (4) export UI and cancellation/recovery tests, (5) Windows fixture pipeline, (6) one Python and one pure-Go build recipe with end-to-end acceptance. Keep these as separate reviewable changes. Initial registry entries need real upstream release and license inspection before claiming support.

Product validation remains outstanding: the request identifies demand, but this review did not measure it. Pilot with people who already have a specific repository they cannot run; measure successful exports and actual successful use on Windows, not just downloads. Collect unsupported reasons to choose subsequent recipes.
