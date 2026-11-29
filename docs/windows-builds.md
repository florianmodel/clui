# Windows source builds

CLUI includes a source-build pilot for a GitHub repository you own. Dispatch, cancellation, and recovery have local regression tests. Recipe revision 2 has also passed live builds and fixtures on separate GitHub-hosted Windows runners for the exact source commits below. Other commits can still require recipe changes.

1. Create a dedicated build repository with no secrets, signing keys, privileged environments, or self-hosted runners. In Windows export, save `clui-windows-build.yml` as `.github/workflows/clui-windows-build.yml` in that repository.
2. Commit the file to the repository's default branch.
3. Enter that repository and ref in CLUI, then save a fine-grained token. Prefer a protected, immutable tag containing the template. CLUI verifies the exact workflow before dispatch and checks the run's commit afterward; a mutable ref can still change between those operations.
4. Choose a fixed recipe and paste the exact 40-character source commit SHA.
5. Select **Build on GitHub**. The workflow builds on one Windows runner and tests the resulting program on a fresh Windows runner with development tools removed from PATH. After success, open the run and download the **clui-windows-…** ZIP. The intermediate artifact is not the final tested result.

The token needs Contents: read, Actions: write, and Metadata: read for the build repository. Builds consume your GitHub Actions minutes. Keep tokens, signing keys, and other secrets out of the repository. CLUI does not run the resulting executable.

The pilot supports yt-dlp (Python/PyInstaller) and fzf (pure Go) only. Use the source commit from the selected upstream repository, not the build repository. Older/newer commits may require recipe changes. The workflow publishes no final artifact when compilation or its fixture fails. Downloaded artifacts retain notices and a build manifest; they are not signed by CLUI. Source and dependency build hooks execute on the Windows runner, and network access is needed to fetch dependencies. The template is not an arbitrary-code hosting sandbox.

Settings are stored in `source-build-settings.json` under CLUI's application data with an encrypted token. The app refuses token storage when the operating system cannot provide secure encryption. A blank token field retains the existing token; revoke it through GitHub when no longer needed. Jobs persist across restarts; use Refresh to reconnect. Closing CLUI does not cancel a remote run—use Cancel or the GitHub run page.

Confirmed dispatch rejections fail immediately and can be retried. A timeout after dispatch is ambiguous: Refresh reconciles the original job rather than launching another build. If cancellation is requested before GitHub exposes that run, it remains pending until the run can be found and GitHub confirms cancellation.

Release exports do not require this setup. They support yt-dlp `.exe` and ripgrep ZIP releases, keep the ZIP's DLL/data/notices intact, verify supplied SHA-256 digests, and check Windows x64 headers without executing the file. Save also creates a uniquely named provenance JSON next to the output. A hash or static file check is not a malware scan or Windows compatibility test.

## Live validation — 2026-09-10

The private `florianmodel/clui-windows-validation` repository contains only the fixed workflow and had no repository secrets during validation. Both runs used workflow commit `b394405b2dcaff71f3e0715b1f705c43267a0bec` (template SHA-256 `88d2be98ee798d81ee2f17c994da2fbef1bef01207a64bc117d4a7d83a3e6df1`).

| Recipe | Source commit | Windows result |
| --- | --- | --- |
| yt-dlp 2026.08.19 | `3a08beaf031ab68f966401ead017ac81fe8486cf` | [Build, version probe, and offline metadata fixture passed](https://github.com/florianmodel/clui-windows-validation/actions/runs/34485297768) |
| fzf v0.74.3 | `15f64c492a08f0840b81540c7d1de35737448086` | [Build, version probe, and filtering fixture passed](https://github.com/florianmodel/clui-windows-validation/actions/runs/34485300321) |

Downloaded final artifacts matched their manifest hashes:

- yt-dlp: `9724f4dd5a7905d1d5e71faeedf873226e5d697efa52c8310d28f9d13626cd32`
- fzf: `f89c0c514da85653f2f3069cb85b70c07ca1f0cee70224620b6b8930e6922e64`

An earlier yt-dlp run failed on an upstream license-download URL. Revision 2 collects local installed-distribution notices and the Python runtime license instead; missing runtime notices fail the build. This evidence covers the listed CLI fixtures, not all upstream functionality, malware scanning, Authenticode signing, or arbitrary GitHub repositories. The fixtures ran on Windows; downloaded executables were inspected without execution on macOS.
