#!/usr/bin/env bash
set -euo pipefail

if ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1; then
  exit 0
fi

# Only time out downloads. Keep package installation outside the retry loop.
fetch() {
  sudo timeout -k 5s "$1" bash -ec '
    apt-get -o Acquire::Languages=none update || {
      code=$?
      echo "::warning::FFmpeg package index refresh failed (exit $code)."
      exit "$code"
    }
    apt-get -o Acquire::Retries=1 install --download-only --no-install-recommends --yes ffmpeg || {
      code=$?
      echo "::notice::FFmpeg package download failed (exit $code)."
      exit "$code"
    }
  '
}

# Try MIT for 60s, then Ubuntu for 190s. Even after timeout grace,
# the shorter six-minute step leaves about 100 seconds for installation.
sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs
if ! fetch 60s; then
  echo "::warning::Retrying FFmpeg using the Ubuntu fallback."
  sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs --fallback
  fetch 190s
fi

sudo apt-get install --no-download --no-install-recommends --yes ffmpeg
ffmpeg -version
ffprobe -version
