#!/usr/bin/env bash
set -euo pipefail

# Ask the locked Playwright CLI which packages this runner is missing.
case "$1" in
  chromium) browser=chromium; extra=() ;;
  broadcast) browser=chromium; extra=(ffmpeg) ;;
  firefox) browser=firefox; extra=(ffmpeg pulseaudio pulseaudio-utils) ;;
  *) echo "Unknown browser setup: $1" >&2; exit 2 ;;
esac
deps=(pnpm --dir apps/web exec playwright install-deps "$browser")
if [[ "$1" == chromium ]] && "${deps[@]}" --dry-run; then
  exit 0
fi

sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs
packages=("${extra[@]}")
install=(apt-get install --no-install-recommends --yes)

# Only bound the network phases. Never interrupt dpkg to switch mirrors.
fetch() {
  sudo timeout -k 5s 75s apt-get -o Acquire::Languages=none update || return 1
  local report
  local -a missing
  if ! report=$("${deps[@]}" --dry-run); then
    # Unknown output takes the ordinary Playwright install path below.
    [[ "$report" =~ Missing\ system\ dependencies\ \(([0-9]+)\): ]] || return 1
    local count=${BASH_REMATCH[1]}
    mapfile -t missing < <(sed -nE 's/^  ([a-z0-9][a-z0-9+.-]*[a-z0-9](:[a-z0-9]+)?)$/\1/p' <<< "$report")
    [[ "$count" -gt 0 && ${#missing[@]} -eq "$count" ]] || return 1
    packages+=("${missing[@]}")
  fi
  [[ ${#packages[@]} -eq 0 ]] ||
    sudo timeout -k 5s 90s "${install[@]}" --download-only "${packages[@]}"
}

if fetch; then
  if [[ ${#packages[@]} -gt 0 ]]; then
    sudo "${install[@]}" --no-download "${packages[@]}"
  fi
  "${deps[@]}" --dry-run
else
  echo "::warning::Browser prerequisites need a fresh install. Retrying with the Ubuntu fallback."
  sudo find /etc/apt -maxdepth 2 -type f \( -name apt-mirrors.txt -o -name '*.list' -o -name '*.sources' \) \
    -exec sed -i 's|https://mirrors\.mit\.edu/ubuntu/|https://security.ubuntu.com/ubuntu/|g' {} +
  "${deps[@]}"
  if [[ ${#extra[@]} -gt 0 ]]; then
    sudo "${install[@]}" "${extra[@]}"
  fi
fi
