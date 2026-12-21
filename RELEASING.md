# Releasing CLUI for macOS

## CI gates

Every pull request and push to `main` runs lint, builds all workspaces, runs the main and renderer suites, assembles an unsigned macOS app for both architectures, and validates app identity, version, icon, renderer assets, packaged code, and analyzer resources. CI then runs the full packaged benchmark on the runner's native architecture and retains its JSON report. A release candidate also needs the clean-machine checks below.

### Packaged reliability benchmark

With FFmpeg (including ffprobe), ImageMagick (including convert), Tesseract and qpdf on PATH, run the following from the repository root on Apple Silicon. On Intel use `dist-electron/mac/CLUI.app`.

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:dir
npm run package:validate
npm run test:benchmark
bash scripts/benchmark-macos.sh dist-electron/mac-arm64/CLUI.app /tmp/clui-benchmark.json
```

The script prepares Pandoc, pdf2docx and VisiData with the production installers in a temporary directory. Downloads need internet. Playwright launches the built app with a disposable profile. Setup and execution use the preload API with fixture paths. The offline pass also types every query into the real home screen and checks the selected job. Offline mode applies to the renderer. The native sandbox separately denies tool network access.

The gate requires 50 requests covering all 44 jobs, each run twice. It checks delivered content, PDF page order, media streams, OCR, output collisions, rejection of a wrong result and an invalid destination, cancellation, local counters and restart. Missing tools or missing jobs fail the full gate. The optional `--projects` filter on `npm run benchmark:electron` is for diagnosis only. Keep the report with each candidate and compare like-for-like runs. Passing fixtures alone cannot establish a production failure-rate improvement.

## Local development builds

Unsigned DMGs are suitable for development and a small group of informed testers. Gatekeeper will warn because these builds are not signed and notarized. Do not present them as consumer-ready.

```bash
npm run build
npm run package:mac
```

## Release hardening

`electronFuses` in `package.json` turns off running the app as Node.js and `NODE_OPTIONS`, and makes it load only its checked ASAR; `package:validate` verifies this. The inspector fuse stays on because the packaged benchmark drives the app through it. Signed candidates use `build/entitlements.mac.release.plist` (library validation on); unsigned local builds need `entitlements.mac.plist`.

## Signed beta candidate

The manual **macOS beta candidate (manual)** workflow builds both configured architectures, signs them with Developer ID, submits them for notarization, staples and verifies the tickets, assesses the mounted apps with Gatekeeper, and creates SHA-256 checksums. It uploads the two DMGs and checksum file as a short-lived workflow artifact. It does not create a GitHub release or publish downloads.

Configure these repository Actions secrets before running `workflow_dispatch`:

- `MACOS_CERTIFICATE_P12_BASE64`: base64-encoded Developer ID Application `.p12` export.
- `MACOS_CERTIFICATE_PASSWORD`: password used to export that certificate.
- `APPLE_API_KEY_P8_BASE64`: base64-encoded App Store Connect API key file.
- `APPLE_API_KEY_ID`: API key ID.
- `APPLE_API_ISSUER`: issuer UUID.

The signing and notarization material is decoded into the runner's temporary directory with restrictive file permissions. The workflow has read-only repository permissions and retains artifacts for 14 days. Protect the workflow and secrets with the repository's normal reviewer and environment controls. Never put signing keys, API keys, or credentials in the repository or build logs.

Before sharing a candidate, download the artifact and verify its checksum file:

```bash
shasum -a 256 -c SHA256SUMS
```

Run the DMGs on clean Apple Silicon and Intel Macs, with a standard non-admin user account. Confirm first launch, microphone permission behavior, and app identity/version. Run the verified-tool fixtures for the supported tool set. Exercise setup cancellation, installation cancellation, retry after cancellation, offline behavior, update rollback, and recovery after a failed or interrupted run. Check that logs contain no secrets, absolute user paths, or file contents. Keep the previous candidate available until the new candidate passes these checks.

## Release checklist

- `npm run lint`
- `npm run build`
- `npm test -w packages/main`
- `npm test -w packages/renderer`
- CI package validation succeeds for both architecture app bundles.
- The full packaged benchmark passes on both signed candidates and its JSON reports are available.
- Both signed DMGs pass checksum, `stapler validate`, strict deep code signature verification, and Gatekeeper assessment.
- Clean Apple Silicon and Intel machine checks above pass.
- Record the tested commit, artifact checksums, test machine/OS versions, and known issues with the candidate.
- Retain the prior known-good candidate and document the rollback steps before distributing the new one.

If a candidate fails, stop distribution, retain its logs and checksums for diagnosis, and return testers to the previous known-good DMG. Do not overwrite or remove user data as part of rollback. Automatic updates should wait until signed release metadata and binaries can be authenticated and served over HTTPS.

## Local signed candidate with Keychain

On an unrestricted Mac with Xcode, a valid Developer ID Application certificate and its private key, and a previously configured notarytool profile, run the following from the repository root. Replace the profile name with the one in your Keychain.

```bash
APPLE_KEYCHAIN_PROFILE="CLUI-notary" npm run beta:mac
```

This runs lint, builds, executes both suites and stops on any failure. The signing step checks the notarization credentials, signs both apps and disk images, submits them to Apple, and verifies the stapled tickets, signatures, Gatekeeper results, architecture and packaged content. Only use the fresh directory printed by this invocation after all checks pass. No GitHub publication occurs.

The manual workflow also downloads the same candidate on two fresh macOS runners and checks that the native app and a renderer process stay running through startup. Wait for both jobs before sharing any artifact. Each runner installs the test dependencies after the clean startup check and exercises the signed app with the same benchmark. Record the interactive checklist above separately on both architectures with a standard user.
