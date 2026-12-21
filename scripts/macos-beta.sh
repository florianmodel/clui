#!/bin/bash
# Invoked from the repository root. Never publishes or reuses old DMGs.
set -euo pipefail
umask 077
[[ "$(uname -s)" == Darwin ]] || { echo "macOS is required" >&2; exit 1; }
if [[ -z "${CSC_LINK:-}" ]]; then
  security find-identity -v -p codesigning | grep -F 'Developer ID Application:' >/dev/null || {
    echo 'No valid Developer ID Application signing identity available.' >&2
    exit 1
  }
fi
if [[ -n "${APPLE_API_KEY:-}" ]]; then
  auth=(--key "$APPLE_API_KEY" --key-id "${APPLE_API_KEY_ID:?}" --issuer "${APPLE_API_ISSUER:?}")
else
  auth=(--keychain-profile "${APPLE_KEYCHAIN_PROFILE:?Set your notarytool Keychain profile name}")
  if [[ -n "${APPLE_KEYCHAIN:-}" ]]; then auth+=(--keychain "$APPLE_KEYCHAIN"); fi
fi
xcrun notarytool history "${auth[@]}" >/dev/null
mkdir -p dist-electron
out=$(mktemp -d "$PWD/dist-electron/beta.XXXXXXXX")
echo "Candidate directory is $out"
export CLUI_BETA_OUT="$out"
umask 022
node --input-type=module <<'JS'
import builder from 'electron-builder';
import { readFileSync } from 'node:fs';
const { build } = JSON.parse(readFileSync('package.json', 'utf8'));
await builder.build({
  targets: builder.Platform.MAC.createTarget(['dmg'], builder.Arch.arm64, builder.Arch.x64),
  publish: 'never',
  config: {
    ...build,
    directories: { ...build.directories, output: process.env.CLUI_BETA_OUT },
    forceCodeSigning: true,
    mac: {
      ...build.mac,
      entitlements: 'build/entitlements.mac.release.plist',
      entitlementsInherit: 'build/entitlements.mac.release.plist',
    },
    dmg: { ...build.dmg, sign: true },
  },
});
JS
npm run package:validate -- "$out"
shopt -s nullglob
images=("$out"/*.dmg)
[[ ${#images[@]} -eq 2 ]] || { echo 'Expected two DMGs.' >&2; exit 1; }

verify_signature() {
  codesign --verify --strict --verbose=2 "$1"
  codesign -dv --verbose=4 "$1" 2>&1 | grep '^Authority=Developer ID Application:' >/dev/null
}
inspect_image() (
  set -euo pipefail
  mount=$(mktemp -d)
  trap 'rmdir "$mount"' EXIT
  hdiutil attach "$1" -readonly -nobrowse -mountpoint "$mount" >/dev/null
  trap 'hdiutil detach "$mount" -quiet && rmdir "$mount"' EXIT
  app="$mount/CLUI.app"
  verify_signature "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  codesign -d --xml --entitlements - "$app" > "$out/signed-entitlements.plist"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.audio-input' "$out/signed-entitlements.plist")" == true ]]
  if /usr/libexec/PlistBuddy -c 'Print :com.apple.security.cs.disable-library-validation' "$out/signed-entitlements.plist" >/dev/null 2>&1; then
    echo 'Library validation is turned off in the signed app.' >&2; exit 1
  fi
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=2 "$app"
  arch=$(lipo -archs "$app/Contents/MacOS/CLUI")
  case "$arch" in
    arm64) original="$out/mac-arm64/CLUI.app" ;;
    x86_64) original="$out/mac/CLUI.app" ;;
    *) echo "Unexpected architecture $arch" >&2; exit 1 ;;
  esac
  cmp "$app/Contents/Resources/app.asar" "$original/Contents/Resources/app.asar"
  cmp "$app/Contents/Info.plist" "$original/Contents/Info.plist"
  basename "$1" > "$out/$arch.image"
)

for image in "${images[@]}"; do
  verify_signature "$image"
  result="$image.notary.json"
  xcrun notarytool submit "$image" "${auth[@]}" --wait --timeout 30m --output-format json > "$result"
  [[ "$(plutil -extract status raw "$result")" == Accepted ]] || {
    echo "Apple did not accept the image. See $result" >&2; exit 1
  }
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  verify_signature "$image"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$image"
  inspect_image "$image"
done
cd "$out"
[[ -s arm64.image && -s x86_64.image ]] || { echo 'Missing a CPU architecture.' >&2; exit 1; }
shasum -a 256 ./*.dmg > SHA256SUMS
shasum -a 256 -c SHA256SUMS
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "candidate=$out" >> "$GITHUB_OUTPUT"; fi
