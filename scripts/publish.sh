#!/usr/bin/env bash
# Publishes the zip of one kind of computer as soon as its own test has passed: publish.sh <zip>
# The release of the tag gets it, and so does the release "newest", where the download links of the
# site and the README point. That one keeps the last zip of each kind while another is still tested.
set -euo pipefail

zip=$1
name=$(basename "$zip")
version=$GITHUB_REF_NAME
export GH_REPO=$GITHUB_REPOSITORY

# GitHub now and then fails for a moment.
retry() {
  for wait in 10 30 60; do
    "$@" && return
    sleep "$wait"
  done
  "$@"
}
exists() { gh release view "$1" --json tagName >/dev/null 2>&1; }
# Whether $1 is the same version as $2, or a later one.
reaches() { [ "$(printf '%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; }

create_version() {
  exists "$version" && return
  local latest=false
  reaches "$version" "$(gh release view --json tagName --jq .tagName 2>/dev/null || echo 0)" && latest=true
  # Another kind of computer may create it at the same moment.
  gh release create "$version" --verify-tag --latest=$latest --title "Research Orchestrator $version" --notes "Download the zip for your computer, extract it, and double-click **Open-Windows.bat** or **Open-Mac.command**. On Linux, right-click **Open-Linux.sh** and choose Run as a Program. Nothing else has to be installed.

- Windows: Research-Orchestrator-win-x64.zip
- Mac with Apple chip (M1 or later): Research-Orchestrator-mac-arm64.zip
- Mac with Intel chip: Research-Orchestrator-mac-x64.zip
- Linux (Intel or AMD): Research-Orchestrator-linux-x64.zip

A zip that is missing below is still being tested.

The first time, Windows may ask: choose More info > Run anyway. On a Mac: System Settings > Privacy & Security > Open Anyway." || exists "$version"
}
create_newest() {
  exists newest && return
  gh release create newest --prerelease --latest=false --target main --title "Newest downloads" --notes "The newest tested zip for each kind of computer. The download links point here." || exists newest
}

retry create_version
retry gh release upload "$version" "$zip" --clobber

retry create_newest
# The label of a zip there is its version. A test that is repeated late must not bring back an older one.
there=$(gh release view newest --json assets --jq ".assets[] | select(.name == \"$name\") | .label")
if reaches "$version" "${there:-0}"; then
  retry gh release upload newest "$zip#$version" --clobber
else
  echo "newest already has $there of $name"
fi
