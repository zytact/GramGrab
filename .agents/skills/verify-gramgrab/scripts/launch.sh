#!/usr/bin/env bash
# Build GramGrab, register a native-messaging host, and start a dedicated
# Chromium that loads the unpacked extension. Prints the session environment,
# which is also written to .local/verify/session.env.
#
# The profile persists across runs at .local/verify-profile/ so a hand-made
# Instagram and WhatsApp Web sign-in survives. Only the run state under
# .local/verify/ is throwaway. On Windows, from WSL or Git Bash, the browser is
# Windows Chrome for Testing instead; ../windows.md covers that path.
#
#   GRAMGRAB_BROWSER   browser binary or name (default: chromium, then Chrome for
#                      Testing in ~/.cache/gramgrab-verify-browser; on Windows,
#                      Chrome for Testing, downloaded on first use)
#   GRAMGRAB_PROFILE   use a different profile directory, e.g. a second account
#   GRAMGRAB_HEADLESS  1 or 0 (default: 1 on Windows or without a display)
set -euo pipefail

here="$(dirname "${BASH_SOURCE[0]}")"
repo="$(cd "$here/../../../.." && pwd)"
restart=no
case "${1:-}" in
  "") ;;
  --restart) restart=yes ;;
  *) echo "Usage: $0 [--restart]" >&2; exit 2 ;;
esac
[ "$#" -le 1 ] || { echo "Usage: $0 [--restart]" >&2; exit 2; }

platform=linux
if [ -n "${WSL_DISTRO_NAME:-}" ] || [ "${OS:-}" = Windows_NT ]; then
  # shellcheck source=windows.sh
  . "$here/windows.sh"
fi
cd "$repo"
session_dir="$repo/.local/verify"
ext_dir="$repo/extension/chromium"

if [ -f "$session_dir/session.env" ]; then
  echo "A session already exists at $session_dir/session.env." >&2
  echo "Run scripts/cleanup.sh before launching another one." >&2
  exit 2
fi

free_port() {
  node -e '
    const s = require("node:net").createServer();
    s.listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port)); s.close(); });
  '
}

browser=""
if [ "$platform" != linux ]; then
  browser="$(win_find_browser)"
  [ -x "$browser" ] || { echo "No Chrome for Testing at ${browser:-$win_browser_dir}. Set GRAMGRAB_BROWSER to a chrome.exe." >&2; exit 2; }
else
  downloaded="$(ls -d "$HOME"/.cache/gramgrab-verify-browser/chrome/linux-*/chrome-linux64/chrome 2>/dev/null | sort -V | tail -n 1 || true)"
  for candidate in "${GRAMGRAB_BROWSER:-}" chromium "$downloaded" google-chrome google-chrome-stable; do
    [ -n "$candidate" ] || continue
    if [ -x "$candidate" ]; then browser="$candidate"; break; fi
    if resolved="$(command -v "$candidate" 2>/dev/null)"; then browser="$resolved"; break; fi
  done
  [ -n "$browser" ] || { echo "No Chromium browser found. Set GRAMGRAB_BROWSER." >&2; exit 2; }

  # A downloaded browser starts without its system libraries and only says so in
  # browser.log after the CDP wait times out, so name them up front.
  missing="$(ldd "$browser" 2>/dev/null | awk '/not found/ {print $1}' || true)"
  if [ -n "$missing" ]; then
    echo "$browser is missing shared libraries:" $missing >&2
    echo "On Ubuntu, sudo apt install libnss3 provides the usual ones." >&2
    exit 2
  fi

  # Google Chrome 137+ ignores --load-extension unless enterprise policy allows it.
  # Chromium and Chrome for Testing still honour it. Say so before burning
  # a minute on a launch that cannot work.
  case "$("$browser" --version 2>/dev/null)" in
    "Google Chrome for Testing"*) ;;
    "Google Chrome"*)
      echo "Google Chrome ignores --load-extension since 137, so the extension will not load." >&2
      echo "Use Chromium or Chrome for Testing: GRAMGRAB_BROWSER=chromium $0" >&2
      exit 2
      ;;
  esac
fi

# On Windows a window would take focus from whatever the person is doing, so
# the browser runs headless unless someone asks for a window.
headless="${GRAMGRAB_HEADLESS:-}"
if [ -z "$headless" ]; then
  if [ "$platform" != linux ] || [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then headless=1; else headless=0; fi
fi
headless_flag=()
[ "$headless" = 1 ] && headless_flag=(--headless --window-size=1280,900)

if [ "$restart" = no ]; then vp run build:chromium >/dev/null; fi
build_fingerprint="$(rg --files "$ext_dir" -0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)"

mkdir -p "$session_dir"
chmod 700 "$session_dir"
if [ "$platform" != linux ]; then
  profile="${GRAMGRAB_PROFILE:-$win_dir/profile}"
  downloads="$win_dir/downloads"
  # Only a profile under gramgrab-verify counts as a verification profile, so
  # the person's own browser profile can never be one.
  root="$(win_path "$win_root")\\" named="$(win_path "$profile")"
  root_key="${root,,}" named_key="${named,,}"
  case "${named_key#"$root_key"}" in
    "$named_key" | *..* | seed | seed\\* | host | host\\* | browser | browser\\*)
      echo "GRAMGRAB_PROFILE must be a profile directory under $root other than seed, host or browser." >&2
      exit 2
      ;;
  esac
  # A new checkout starts from the sign-ins the last signin.sh saved, so only the
  # first checkout on a machine needs a person to sign in.
  if [ ! -f "$profile/Local State" ] && [ -z "${GRAMGRAB_PROFILE:-}" ] && [ -f "$win_seed/Local State" ]; then
    win_copy_signins "$win_seed" "$profile"
  fi
  if [ -n "$(win_profile_pids "$(win_path "$profile")")" ]; then
    echo "Profile $profile is in use by another browser." >&2
    echo "Run scripts/cleanup.sh, or wait for that run to end." >&2
    exit 2
  fi
  mkdir -p "$profile/Default" "$downloads"
else
  profile="${GRAMGRAB_PROFILE:-$repo/.local/verify-profile}"
  downloads="$session_dir/downloads"

  # A running browser that holds the profile takes the launch over and never opens
  # this run's CDP port, so fail with the owner instead of a port timeout.
  lock_pid="$(readlink "$profile/SingletonLock" 2>/dev/null | sed 's/.*-//' || true)"
  if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
    echo "Profile $profile is in use by browser pid $lock_pid." >&2
    echo "Copy it and set GRAMGRAB_PROFILE to the copy, or wait for that run to end." >&2
    exit 2
  fi
  mkdir -p "$profile/NativeMessagingHosts" "$profile/Default" "$downloads"
fi

# Force the download directory on every launch, not only the first. Chromium
# rewrites Preferences on exit, and a profile that arrived any other way would
# otherwise send accepted downloads to the real ~/Downloads with no warning.
node -e '
  const {readFileSync,writeFileSync,existsSync}=require("node:fs");
  const [file,dir]=process.argv.slice(1);
  let prefs={};
  if (existsSync(file)) {
    try { prefs=JSON.parse(readFileSync(file,"utf8")); } catch { prefs={}; }
  }
  prefs.download={...prefs.download,default_directory:dir,prompt_for_download:false};
  prefs.savefile={...prefs.savefile,default_directory:dir};
  writeFileSync(file,JSON.stringify(prefs));
' "$profile/Default/Preferences" "$([ "$platform" != linux ] && win_path "$downloads" || echo "$downloads")"

# Chromium caches the extension's service worker script per profile and does not
# re-read it just because the unpacked directory changed. A rebuilt extension
# would then run the previous worker, which reads as "the fix does not work"
# when the fix was never loaded. Dropping the registration forces a re-read.
#
# This costs no sign-in: Instagram's session lives in Default/Cookies and the
# WhatsApp Web link lives in Default/IndexedDB. Only Database and ScriptCache
# live here, and both are rebuilt on demand. Removing ScriptCache alone leaves
# a registration pointing at a script that is gone, which fails to start at all.
if [ "$restart" = yes ]; then
  [ -f "$profile/.gramgrab-verification-build" ] &&
    [ "$(cat "$profile/.gramgrab-verification-build")" = "$build_fingerprint" ] || {
      echo "Restart requires the unchanged build from a successful fresh launch." >&2
      exit 2
    }
else
  rm -rf "$profile/Default/Service Worker"
fi

# The manifest `key` pins the extension ID, so unpacked builds share the release ID.
ext_id="$(node --input-type=module -e '
  const { pathToFileURL } = await import("node:url");
  const { CHROMIUM_EXTENSION_ID } = await import(pathToFileURL(process.argv[1]));
  process.stdout.write(CHROMIUM_EXTENSION_ID);
' "$repo/apps/extension/scripts/release.mjs")"

if [ "$platform" = native ]; then
  # The native host listens on a named pipe on Windows, one per checkout.
  ipc_path="\\\\.\\pipe\\gramgrab-verify-$win_id"
else
  ipc_path="$session_dir/gramgrab.sock"
  if [ "${#ipc_path}" -gt 107 ]; then
    echo "Socket path $ipc_path exceeds the 107-byte Unix socket limit. Launch from a shorter checkout path or a symlink to it." >&2
    exit 1
  fi
fi

browser_env=(GRAMGRAB_IPC_PATH="$ipc_path")
if [ "$platform" != linux ]; then
  # A Windows browser cannot load an extension or profile from the WSL filesystem,
  # so the build is copied next to the profile.
  rm -rf "$win_dir/ext"
  cp -r "$ext_dir" "$win_dir/ext"
  win_register_host
  # The host batch file reads GRAMGRAB_VERIFY_HOST to tell a verify browser from
  # the person's own and to find this session's launcher. From WSL, WSLENV
  # carries the variables through the browser, which picks its own CDP port and
  # prints it, since WSL cannot test which Windows ports are free.
  browser_env+=(GRAMGRAB_VERIFY_HOST="$win_launcher")
  if [ "$platform" = wsl ]; then
    browser_env+=(
      GRAMGRAB_VERIFY_DISTRO="$WSL_DISTRO_NAME"
      WSLENV="${WSLENV:+$WSLENV:}GRAMGRAB_IPC_PATH:GRAMGRAB_VERIFY_HOST:GRAMGRAB_VERIFY_DISTRO"
    )
    debug_port=0
  else
    debug_port="$(free_port)"
  fi
  browser_args=(--user-data-dir="$(win_path "$profile")" --load-extension="$(win_path "$win_dir/ext")")
else
  debug_port="$(free_port)"
  sed -e "s#__GRAMGRAB_NATIVE_HOST_PATH__#$repo/apps/native-host/bin/gramgrab-native-host.mjs#" \
      "$repo/apps/native-host/manifests/chromium.json" \
      > "$profile/NativeMessagingHosts/dev.zytact.gramgrab.json"
  browser_args=(--user-data-dir="$profile" --load-extension="$ext_dir")
fi

env "${browser_env[@]}" nohup "$browser" \
  "${browser_args[@]}" \
  --remote-debugging-port="$debug_port" \
  --no-first-run \
  --no-default-browser-check \
  "${headless_flag[@]}" \
  about:blank \
  >"$session_dir/browser.log" 2>&1 &
pid=$!

port="$debug_port"
relay_pid=""
if [ "$platform" = wsl ]; then
  # WSL cannot reach Windows 127.0.0.1 without mirrored networking, so a relay
  # forwards a local port to the one the browser printed.
  windows_port=""
  for _ in $(seq 1 60); do
    windows_port="$(sed -n 's#^DevTools listening on ws://127.0.0.1:\([0-9]*\)/.*#\1#p' "$session_dir/browser.log" 2>/dev/null || true)"
    [ -n "$windows_port" ] && break
    sleep 0.5
  done
  if [ -n "$windows_port" ]; then
    port="$(free_port)"
    nohup node "$here/cdp-relay.mjs" "$windows_port" "$port" >>"$session_dir/relay.log" 2>&1 &
    relay_pid=$!
  fi
elif [ "$platform" = native ]; then
  # Git Bash's $! can name a launcher rather than the browser, so record the
  # Windows PID of the browser that holds this profile.
  pid=""
  for _ in $(seq 1 60); do
    pid="$(win_profile_pids "$(win_path "$profile")" | head -n 1)"
    [ -n "$pid" ] && break
    sleep 0.5
  done
fi

# Single-quoted so a Windows path or pipe name keeps its backslashes when
# sourced. doctor.mjs reverses the same quoting.
quote() { printf "'%s'" "${1//\'/\'\\\'\'}"; }
cat > "$session_dir/session.env" <<ENV
export GRAMGRAB_VERIFY_PLATFORM=$(quote "$platform")
export GRAMGRAB_VERIFY_PID=$(quote "$pid")
export GRAMGRAB_VERIFY_BROWSER=$(quote "$browser")
export GRAMGRAB_CDP_PORT=$(quote "$port")
export GRAMGRAB_EXT_ID=$(quote "$ext_id")
export GRAMGRAB_IPC_PATH=$(quote "$ipc_path")
export GRAMGRAB_VERIFY_DIR=$(quote "$session_dir")
export GRAMGRAB_VERIFY_PROFILE=$(quote "$profile")
export GRAMGRAB_VERIFY_DOWNLOADS=$(quote "$downloads")
export GRAMGRAB_VERIFY_HEADLESS=$(quote "$headless")
export GRAMGRAB_VERIFY_RELAY_PID=$(quote "$relay_pid")
ENV

for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$port/json/version" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:$port/json/version" >/dev/null 2>&1 || {
  echo "The browser never opened a CDP port. See $session_dir/browser.log" >&2
  exit 1
}

# The extension's service worker connects to the native host on startup, so the
# endpoint appearing proves the extension loaded and native messaging is wired.
# A named pipe is not a file, so on Windows only a connection proves it is there.
ipc_ready() {
  if [ "$platform" = native ]; then
    node -e '
      const socket = require("node:net").connect(process.argv[1]);
      socket.on("connect", () => { socket.destroy(); process.exit(0); });
      socket.on("error", () => process.exit(1));
    ' "$ipc_path"
  else
    [ -S "$ipc_path" ]
  fi
}
for _ in $(seq 1 60); do
  ipc_ready && break
  sleep 0.5
done
ipc_ready || {
  echo "No native host endpoint at $ipc_path after 30s." >&2
  echo "Run scripts/doctor.mjs to see whether the extension loaded at all." >&2
  exit 1
}

printf '%s\n' "$build_fingerprint" > "$profile/.gramgrab-verification-build"
cat "$session_dir/session.env"
