#!/bin/sh
# Double-click to open Research Orchestrator on a Mac. Everything it needs comes with this folder.
cd "$(dirname "$0")" || exit 1
# macOS marks every downloaded file. Once the person has allowed this file, allow the ones it runs too.
xattr -dr com.apple.quarantine tools bundled app 2>/dev/null
if [ -d bundled ] && ! cmp -s bundled/version.txt tools/version.txt; then
  echo "Preparing..."
  case $(uname -m) in arm64) mac=mac-arm64 ;; *) mac=mac-x64 ;; esac
  mkdir -p tools
  for file in bundled/$mac/*.tar.gz; do tar -xzf "$file" -C tools || exit 1; done
  chmod +x tools/node tools/uv tools/uvx tools/tectonic
  cp bundled/version.txt tools/version.txt
fi
exec tools/node scripts/app.mjs "$@"
