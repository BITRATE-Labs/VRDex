#!/usr/bin/env bash
set -euo pipefail

if ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1; then
  exit 0
fi

# Only time out downloads. Keep package installation outside the retry loop.
fetch() {
  sudo timeout -k 5s "$1" bash -ec '
    if [[ "$1" == refresh ]]; then
      apt-get -o Acquire::Languages=none update || {
        code=$?
        echo "::warning::FFmpeg package index refresh failed (exit $code)."
        exit "$code"
      }
    fi
    apt-get -o Acquire::Retries=1 install --download-only --no-install-recommends --yes ffmpeg || {
      code=$?
      echo "::notice::FFmpeg package download failed ($1, exit $code)."
      exit "$code"
    }
  ' -- "$2"
}

# Allow about 90 seconds of the shortest step for offline installation,
# including five seconds of grace for each download timeout.
if ! fetch 35s cached; then
  sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs
  if ! fetch 55s refresh; then
    echo "::warning::Retrying FFmpeg using the Ubuntu fallback."
    sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs --fallback
    fetch 165s refresh
  fi
fi

sudo apt-get install --no-download --no-install-recommends --yes ffmpeg
ffmpeg -version
ffprobe -version
