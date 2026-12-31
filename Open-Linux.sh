#!/bin/sh
# Opens Research Orchestrator on Linux: right-click > Run as a Program. Everything it needs comes with this folder.
cd "$(dirname "$0")" || exit 1
if [ -d bundled ] && ! cmp -s bundled/version.txt tools/version.txt; then
  echo "Preparing..."
  mkdir -p tools
  for file in bundled/linux-x64/*.tar.gz; do tar -xzf "$file" -C tools || exit 1; done
  chmod +x tools/node tools/uv tools/uvx tools/tectonic
  cp bundled/version.txt tools/version.txt
fi
exec tools/node scripts/app.mjs "$@"
