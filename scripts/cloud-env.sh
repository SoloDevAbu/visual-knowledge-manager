# Source in each new Linux shell after setup.
export PATH="$HOME/.cargo/bin:$PATH"
export VKM_DEPS="${VKM_DEPS:-$HOME/.cache/vkm/trixie}"
if [[ -d "$VKM_DEPS/usr/lib/x86_64-linux-gnu" ]]; then
  lib="$VKM_DEPS/usr/lib/x86_64-linux-gnu"
  export PKG_CONFIG_PATH="$lib/pkgconfig:$VKM_DEPS/usr/share/pkgconfig"
  export LD_LIBRARY_PATH="$lib:$VKM_DEPS/usr/lib"
  export LIBRARY_PATH="$LD_LIBRARY_PATH"
  export PATH="$VKM_DEPS/usr/bin:$PATH"
fi
if command -v chromium >/dev/null; then export CHROMIUM_PATH="$(command -v chromium)"; fi
