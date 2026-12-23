#!/bin/sh
# Double-click on a Mac.
cd "$(dirname "$0")" || exit 1
if [ -x tools/node ]; then
  # macOS marks every downloaded file. Once the person has allowed this file, allow the rest of the package too.
  xattr -dr com.apple.quarantine . 2>/dev/null
  exec tools/node start.mjs "$@"
fi
exec node start.mjs "$@"
