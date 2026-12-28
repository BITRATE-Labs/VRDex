#!/usr/bin/env bash
set -euo pipefail

case "$1" in
  chromium|functional) browser=chromium; extra=() ;;
  broadcast) browser=chromium; extra=(ffmpeg) ;;
  firefox) browser=firefox; extra=() ;;
  *) echo "Unknown browser setup: $1" >&2; exit 2 ;;
esac
deps=(pnpm --dir apps/web exec playwright install-deps "$browser")
install=(apt-get install --no-install-recommends --yes)
packages=("${extra[@]}")

# Data Flow and health checks use default headless Chromium. A headed
# project or custom channel also needs a matching download and probe.
probe_chromium() {
  pnpm --dir apps/web exec node --input-type=module -e '
    import { chromium } from "@playwright/test";
    const browser = await chromium.launch();
    await browser.close();
  '
}
if [[ "$1" == functional ]]; then
  if probe_chromium; then
    echo "Headless Chromium launched without installing system packages."
    exit 0
  fi
  echo "::warning::Chromium launch failed. Installing system dependencies before retrying."
fi

# Older CLIs may print a command and exit zero without checking the runner.
ready() {
  [[ "$1" != *"Missing system dependencies"* ]] && grep -Fxq "All system dependencies are installed." <<< "$1"
}
if [[ "$1" == chromium ]] && report=$("${deps[@]}" --dry-run 2>&1) && ready "$report"; then
  echo "$report"
  exit 0
fi

mirror=(sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs --browser)
"${mirror[@]}"
# Reserve the last minute of the nine-minute Firefox step for offline installation.
transfer() {
  local seconds=$1
  shift
  if [[ "$browser" == firefox ]]; then
    local remaining=$((480 - SECONDS))
    if ((remaining <= 0)); then
      echo "::error::Firefox package download budget exhausted." >&2
      exit 1
    fi
    if ((remaining < seconds)); then seconds=$remaining; fi
  fi
  sudo timeout -k 5s "${seconds}s" "$@"
}

refresh() {
  transfer 75 apt-get -o Acquire::Languages=none update
}

# A print-only CLI needs the ordinary installer, not a new mirror.
change_mirror=true
# Only bound the network phases. Never interrupt dpkg to switch mirrors.
fetch() {
  refresh || return 1
  local report
  local -a missing
  if report=$("${deps[@]}" --dry-run 2>&1); then
    ready "$report" || { change_mirror=false; unexpected "$report"; return 1; }
  elif [[ "$report" =~ Missing\ system\ dependencies\ \(([0-9]+)\): ]]; then
    local count=${BASH_REMATCH[1]}
    mapfile -t missing < <(sed -nE 's/^  ([a-z0-9][a-z0-9+.-]*[a-z0-9](:[a-z0-9]+)?)$/\1/p' <<< "$report")
    if [[ "$count" -eq 0 || ${#missing[@]} -ne "$count" ]]; then
      unexpected "$report"
      return 1
    fi
    packages+=("${missing[@]}")
  else
    unexpected "$report"
    return 1
  fi
  [[ ${#packages[@]} -eq 0 ]] ||
    transfer 120 "${install[@]}" --download-only "${packages[@]}"
}

unexpected() {
  printf 'Unexpected Playwright dependency report: %.240s\n' "${1//$'\n'/ }" >&2
}

audio_retry_mirror=(--fallback)
if fetch; then
  if [[ ${#packages[@]} -gt 0 ]]; then
    sudo "${install[@]}" --no-download "${packages[@]}"
  fi
  "${deps[@]}" --dry-run
else
  if [[ "$change_mirror" == true ]]; then
    echo "::warning::Retrying browser setup on the Ubuntu archive."
    "${mirror[@]}" --fallback
    # If audio also stalls, switch back to the primary instead of retrying the archive.
    audio_retry_mirror=()
  fi
  "${deps[@]}"
  if [[ ${#extra[@]} -gt 0 ]]; then
    sudo "${install[@]}" "${extra[@]}"
  fi
fi

if [[ "$1" == functional ]] && ! probe_chromium; then
  echo "::error::Chromium still cannot launch after installing system dependencies." >&2
  exit 1
fi

# Keep recommended audio packages. Time out only the transfer, never dpkg.
if [[ "$1" == firefox ]]; then
  media=(ffmpeg pulseaudio pulseaudio-utils)
  download=(apt-get install --yes --download-only "${media[@]}")
  if ! transfer 75 "${download[@]}"; then
    echo "::warning::Retrying audio packages on the other Ubuntu mirror."
    "${mirror[@]}" "${audio_retry_mirror[@]}"
    refresh
    transfer 480 "${download[@]}"
  fi
  sudo apt-get install --yes --no-download "${media[@]}"
fi
