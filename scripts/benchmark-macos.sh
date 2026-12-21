#!/usr/bin/env bash
# Run against an already assembled app. Never use the user's CLUI profile.
set -euo pipefail
app=${1:?Pass the path to CLUI.app}
report=${2:?Pass a report filename}
test -x "$app/Contents/MacOS/CLUI"
for tool in ffmpeg ffprobe convert tesseract qpdf; do
  command -v "$tool" >/dev/null || { echo "Missing benchmark dependency $tool" >&2; exit 1; }
done
work=$(mktemp -d "${TMPDIR:-/tmp}/clui-tools.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
node scripts/prepare-benchmark-tools.mjs "$work/tools"
for tool in ffmpeg ffprobe convert tesseract qpdf; do
  ln -s "$(command -v "$tool")" "$work/tools/bin/$tool"
done
npm run benchmark:electron -- --strict --executable "$app/Contents/MacOS/CLUI" \
  --tools-dir "$work/tools/bin" --report "$report"
