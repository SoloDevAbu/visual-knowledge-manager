#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/cloud-env.sh
node -e 'if(process.versions.node.split(".")[0] !== "24") throw Error("Use Node 24")'
if ! command -v rustup >/dev/null; then
  curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --component clippy,rustfmt
fi
rustup component add rustfmt clippy

if ! pkg-config --exists openssl webkit2gtk-4.1 ayatana-appindicator3-0.1; then
  packages=(build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev xvfb xauth xdotool)
  if [[ $EUID == 0 ]] || (command -v sudo && sudo -n true); then
    elevate=()
    if [[ $EUID != 0 ]]; then elevate=(sudo -n); fi
    "${elevate[@]}" apt-get update
    "${elevate[@]}" apt-get install -y --no-install-recommends "${packages[@]}"
  else
    # Codex Debian image has the compiler but no sudo. Extract verified packages locally.
    grep -qx 'VERSION_CODENAME=trixie' /etc/os-release
    test "$(dpkg --print-architecture)" = amd64
    mkdir -p "$VKM_DEPS"/{lists/partial,archives/partial}
    echo 'deb https://deb.debian.org/debian trixie main' > "$VKM_DEPS/apt.list"
    apt_local() {
      /usr/bin/apt-get -o Dir::State::lists="$VKM_DEPS/lists" -o Dir::Cache::archives="$VKM_DEPS/archives" \
        -o Dir::Etc::sourcelist="$VKM_DEPS/apt.list" -o Dir::Etc::sourceparts=- -o Acquire::Languages=none "$@"
    }
    apt_local update
    apt_local -o Debug::NoLocking=1 install --download-only -y --no-install-recommends "${packages[@]}"
    for deb in "$VKM_DEPS"/archives/*.deb; do dpkg-deb -x "$deb" "$VKM_DEPS"; done
    source scripts/cloud-env.sh
    for file in "$lib"/*.so; do
      if [[ -L $file && ! -e $file ]]; then
        target="/usr/lib/x86_64-linux-gnu/$(readlink "$file")"
        if [[ -e $target ]]; then ln -sf "$target" "$file"; fi
      fi
    done
    sed -i "s|^prefix=/usr$|prefix=$VKM_DEPS/usr|" "$lib"/pkgconfig/*.pc "$VKM_DEPS"/usr/share/pkgconfig/*.pc
  fi
fi
pkg-config --modversion webkit2gtk-4.1
fingerprint=$(cat package*.json .nvmrc | sha256sum)
if [[ $(cat node_modules/.vkm-installed 2>/dev/null || true) != "$fingerprint" || ! -x node_modules/.bin/tauri ]] || ! npm ls --depth=0 >/dev/null; then
  npm ci --prefer-offline --no-audit --no-fund
  echo "$fingerprint" > node_modules/.vkm-installed
fi
if [[ -z ${CHROMIUM_PATH:-} ]]; then npx playwright install --only-shell chromium; fi
cargo fetch --locked --manifest-path src-tauri/Cargo.toml --target "$(rustc -vV | awk '/^host:/ {print $2}')"
