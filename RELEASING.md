# Releasing CLUI for macOS

## Local and private alpha builds

Unsigned DMGs are suitable for development and a small group of informed testers. macOS will show a strong Gatekeeper warning; testers may need to use **Open** from Finder's context menu. Do not present these builds as consumer-ready.

```bash
npm run build
npm run package:mac
```

## Public beta or production

Public downloads should be signed with a **Developer ID Application** certificate and notarized by Apple. This requires an Apple Developer Program membership. CLUI already enables Electron's hardened runtime; signing credentials should live in CI secrets, never in the repository.

Recommended sequence:

1. Enroll in the Apple Developer Program.
2. Create a Developer ID Application certificate.
3. Configure electron-builder signing through `CSC_LINK` and `CSC_KEY_PASSWORD` CI secrets.
4. Create an App Store Connect API key or notarization credentials and configure electron-builder notarization.
5. Build both architectures, notarize the DMGs, and staple the tickets.
6. Verify with `codesign --verify --deep --strict`, `spctl --assess`, and a clean Mac user account.
7. Publish checksums and retain the previous release for rollback.

## Required release gates

- `npm run lint`
- `npm test --workspace=packages/main`
- `npm run build`
- Packaged DMG launches on Apple Silicon and Intel.
- Verified-tool fixtures pass on a clean machine.
- Installation cancellation, retry, offline mode, and update rollback are exercised.
- No signing keys, API keys, file paths, or user content appear in logs.

Automatic updates should be added only after signed releases are available: update manifests and binaries must be signed and served over HTTPS.
