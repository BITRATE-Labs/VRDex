#!/usr/bin/env bash
set -euo pipefail

case "$1" in
  chromium) browser=chromium; extra=() ;;
  broadcast) browser=chromium; extra=(ffmpeg) ;;
  firefox) browser=firefox; extra=() ;;
  *) echo "Unknown browser setup: $1" >&2; exit 2 ;;
esac
deps=(pnpm --dir apps/web exec playwright install-deps "$browser")
install=(apt-get install --no-install-recommends --yes)
packages=("${extra[@]}")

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
refresh() {
  sudo timeout -k 5s 75s apt-get -o Acquire::Languages=none update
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
    sudo timeout -k 5s 120s "${install[@]}" --download-only "${packages[@]}"
}

unexpected() {
  printf 'Unexpected Playwright dependency report: %.240s\n' "${1//$'\n'/ }" >&2
}

if fetch; then
  if [[ ${#packages[@]} -gt 0 ]]; then
    sudo "${install[@]}" --no-download "${packages[@]}"
  fi
  "${deps[@]}" --dry-run
else
  if [[ "$change_mirror" == true ]]; then
    echo "::warning::Retrying browser setup on the Ubuntu archive."
    "${mirror[@]}" --fallback
  fi
  "${deps[@]}"
  if [[ ${#extra[@]} -gt 0 ]]; then
    sudo "${install[@]}" "${extra[@]}"
  fi
fi

# Keep recommended audio packages. Time out only the transfer, never dpkg.
if [[ "$1" == firefox ]]; then
  media=(ffmpeg pulseaudio pulseaudio-utils)
  download=(sudo timeout -k 5s 75s apt-get install --yes --download-only "${media[@]}")
  if ! "${download[@]}"; then
    echo "::warning::Retrying audio packages on the Ubuntu archive."
    "${mirror[@]}" --fallback
    refresh
    "${download[@]}"
  fi
  sudo apt-get install --yes --no-download "${media[@]}"
fi
