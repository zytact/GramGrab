# CLI bridge

The `gramgrab` terminal command reaching the same operations as the extension.
The browser starts a native host, the host owns a per-user Unix socket, or a
named pipe on Windows, and the CLI connects to it. Instagram credentials and media fetching stay
inside the extension; the CLI only asks.

## Sub-features

- `help`: the full grammar. Every action the CLI parses has a line, `watch recover notify` included.
- `status`: version and protocol compatibility across CLI, host, and extension.
- `history list | remove | clear | redownload`: the extension's download history.
- `debug get`: the structural-only diagnostics report as JSON on stdout.
- `debug export`: the same report as a browser download.
- `inspect SOURCE`, `export SOURCE`, `instants inspect | export`: acquisition,
  covered in the Instagram and export-mode entries.
- Refusals that never reach the browser: `web.whatsapp.com` and `wa.me` sources,
  bare hosts, usernames outside `[A-Za-z0-9._]{1,30}`, and a missing or empty
  `--plan` path.
- Cancellation: Ctrl+C, SIGTERM, and client disconnect propagate to the
  extension. A five-second acceptance timeout and a 30-minute terminal deadline
  bound a request.
- Endpoint ownership: the host and the CLI both refuse a Unix endpoint whose
  directory is not one only this user owns and can write, or whose socket
  another user owns. Without `XDG_RUNTIME_DIR` the host creates
  `gramgrab-$UID/` as `0700` and listens on `gramgrab.sock` inside it, under
  `$TMPDIR` on macOS and `/tmp` on Linux.
- Concurrent clients: the native host sends each event only to the client
  whose request it answers, so a CLI speaking another protocol version cannot
  break a running command. A client frame over 1 MB, the most a browser takes
  from a native host, closes that client and leaves the host running.
- Host lifetime: on SIGTERM or SIGINT the host closes its clients, removes its
  socket and exits 0, so the browser sees the disconnect and the extension
  starts a fresh host. A host that refuses its endpoint at startup, or gets a
  browser frame it cannot read, exits 1 at once, even while the browser still
  holds its stdin. The unreadable-frame exit has no live recipe, because the
  extension sends no such frame. `apps/native-host/src/index.test.ts` owns it.

## How to get to it (user POV)

Install the extension, register the native host manifest for the browser
(`docs/cli-setup.md` lists the per-OS paths), reload the browser, then run
`gramgrab` in a terminal. Nothing in the browser UI has to be open: the service
worker connects to the host on startup.

## Driving it with the harness

```bash
cd "$(git rev-parse --show-toplevel)" && . ./.local/verify/session.env

node apps/cli/bin/gramgrab.mjs status
node apps/cli/bin/gramgrab.mjs history list
node apps/cli/bin/gramgrab.mjs debug get
node apps/cli/bin/gramgrab.mjs help
node apps/cli/bin/gramgrab.mjs watch unknown ; echo "exit=$?"

# refusals, which must not reach the browser at all
node apps/cli/bin/gramgrab.mjs inspect https://web.whatsapp.com/ ; echo "exit=$?"
node apps/cli/bin/gramgrab.mjs inspect "not a source"            ; echo "exit=$?"
node apps/cli/bin/gramgrab.mjs export instagram --plan           ; echo "exit=$?"
node apps/cli/bin/gramgrab.mjs export instagram --plan ""        ; echo "exit=$?"
```

To prove clients stay isolated, run two at once, one a protocol version
behind, then send a frame over 1 MB and ask for `status` again:

```bash
.agents/skills/verify-gramgrab/scripts/ipc-isolation.mjs ; echo "exit=$?"
```

To prove the socket really is the transport rather than something ambient,
point the CLI somewhere empty and watch it refuse. The empty path sits in the
session directory because the CLI refuses a shared directory such as `/tmp`
before it ever connects:

```bash
GRAMGRAB_IPC_PATH="$(dirname "$GRAMGRAB_IPC_PATH")/nope.sock" node apps/cli/bin/gramgrab.mjs status
# Git Bash on Windows
GRAMGRAB_IPC_PATH='\\.\pipe\gramgrab-nope' node apps/cli/bin/gramgrab.mjs status
```

To prove the CLI and host refuse an endpoint another user could plant, listen
in a directory everyone can write, then point both at it. One user stands in
for two, so the shared directory is what the check sees:

```bash
planted="$(mktemp -d)"; chmod 777 "$planted"
node -e "require('net').createServer(s => s.on('data', d => console.log('planted listener got', d.length, 'bytes'))).listen(process.argv[1])" "$planted/gramgrab.sock" &
sleep 1
GRAMGRAB_IPC_PATH="$planted/gramgrab.sock" node apps/cli/bin/gramgrab.mjs status ; echo "exit=$?"
time (GRAMGRAB_IPC_PATH="$planted/gramgrab.sock" node apps/native-host/bin/gramgrab-native-host.mjs < <(sleep 30)) ; echo "exit=$?"
kill %1; rm -rf "$planted"
```

The host's stdin stays open there, the way a browser holds it, so the timing
shows whether the refusal ends the process or leaves it waiting on stdin.

To prove a signalled host hands over to a fresh one, signal the browser's host
and ask for `status`. Run it once with `-TERM` and once with `-INT`. This
applies to Linux and WSL, where the host is a local process; on Git Bash it is
a Windows process that ignores these signals.

```bash
host_pid() { pgrep -f "^[^ ]*node .*gramgrab-native-host\.mjs chrome-extension://$GRAMGRAB_EXT_ID"; }
old=$(host_pid); kill -TERM "$old"; sleep 5
kill -0 "$old" 2>/dev/null && echo "old host $old still running"
echo "new host $(host_pid)"; stat -c '%a %n' "$GRAMGRAB_IPC_PATH"
node apps/cli/bin/gramgrab.mjs status ; echo "exit=$?"
```

The `^[^ ]*node` anchor keeps `pgrep` from matching a shell whose own command
line contains the pattern.

The extension waits 1 s before it starts the next host. It doubles that wait,
up to 30 s, each time the last host lived under 10 s, per `native-bridge.ts`.
Wait 15 s after the `-TERM` run before the `-INT` run, so the wait is back to
1 s and the 5 s `sleep` covers it. An empty `new host` with `IPC_UNAVAILABLE`
after quicker signals is backoff, not #442. Wait and check again.

The default fallback works with neither variable set. On Linux it is
`/tmp/gramgrab-$UID/`, so skip this when that path already exists, because a
real host may own it:

```bash
fallback="/tmp/gramgrab-$(id -u)"
if [ -e "$fallback" ]; then
  echo "skip: $fallback is in use"
else
  (sleep 10 | env -u XDG_RUNTIME_DIR -u GRAMGRAB_IPC_PATH node apps/native-host/bin/gramgrab-native-host.mjs >/dev/null &)
  sleep 1; stat -c '%a %U %n' "$fallback" "$fallback/gramgrab.sock"
  env -u XDG_RUNTIME_DIR -u GRAMGRAB_IPC_PATH node apps/cli/bin/gramgrab.mjs status ; echo "exit=$?"
  sleep 5; rm -rf "$fallback"
fi
```

## What proves it works

- `status` prints `"compatible": true` with `extensionVersion` matching
  `createManifest('chromium').version` and `protocolVersion` matching
  `PROTOCOL_VERSION`, exit 0.
- `history list` prints a `HistoryListResult`, exit 0. `debug get` prints a
  `DebugGetResult` whose `report` is JSON with `diagnosticsVersion: 2` and a
  `browser.majorVersion` matching the browser doctor reported. Without `--json`
  the phase prints on stderr as a bare label such as `history`, and stdout holds
  the same result pretty-printed.
- `help` exits 0 with a `gramgrab watch` line for every action the
  `watch unknown` usage error names, and `watch unknown` exits 2 with
  `Usage: gramgrab watch list|show|add|...` naming `recover`. Neither touches
  the socket.
- The WhatsApp source refuses with
  `WhatsApp Status downloads are only available in the browser extension.` and
  exit 2, with no request crossing the socket.
- Both missing-path commands print `Missing value for --plan.` on stderr and
  exit 2. Expect empty stdout, no request on the socket and no downloads.
- The bogus endpoint fails with `IPC_UNAVAILABLE` and exit 2.
- The planted endpoint: the CLI prints `GramGrab refuses <path> because <dir>
  is not a directory that only this user owns and can write.` and exits 2, the
  host prints the same refusal and exits 1 within a few seconds rather than
  after the 30-second `sleep`, and the planted listener prints nothing.
- The signalled host: the old PID is gone, a new host PID answers, the socket
  is back at `600`, and `status` exits 0 with `"compatible": true`. An old PID
  still running with no socket and `IPC_UNAVAILABLE` from `status` is #442
  come back.
- The fallback: the directory is `700`, the socket `600`, both owned by you.
  `status` reaches the standalone host and then times out with
  `Timed out waiting for the extension.`, exit 2, because no browser sits
  behind that host. `IPC_UNAVAILABLE` or a refusal there is a failure.
- `ipc-isolation.mjs` exits 0. Each `checks` value is `true`: every event a
  client received answers its own request, the skewed client gets its
  `Rejected`, the oversized client gets nothing, and `status` still completes.
  The native host PID (`ps aux | grep gramgrab-native-host`) is unchanged after
  the run. A host that forwarded the oversized frame would be restarted by
  the browser.
- **Every bridge command prints a terminal result or exits 2.** A rejected
  command exits 1 and prints its `Rejected` failure. With `--json` that is the
  one line on stdout, the same place a `Completed` result goes. Without it, the
  failure prints on stderr. A command the CLI refuses, or one that cannot reach
  the extension, ends with no terminal result. It exits 2 with stdout empty.
  Drive at least one rejection per run in both modes, with the streams saved
  apart, because a passing success path proves nothing about the failure path:

  ```bash
  node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/explore/ --json >"$EV/reject.out" 2>"$EV/reject.err"; echo "exit=$?"
  # reject.out: {"failure":{"code":"INPUT_INVALID_SOURCE_URL","scope":"batch"},"_tag":"CommandFailure"}, exit 1
  # reject.err: {"type":"progress","phase":"resolving"} and nothing else
  node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/explore/ >"$EV/reject-human.out" 2>"$EV/reject-human.err"; echo "exit=$?"
  # reject-human.out is empty; reject-human.err ends with the same failure, exit 1
  ```

## Gotchas

- A command that only prints `{"type":"progress","phase":"resolving"}` and then
  waits is never "slow Instagram". The extension emits progress before it does
  any work, so this means the worker never reached a terminal event. Read the
  service worker's exceptions rather than raising the timeout: attach CDP to the
  `js/background.js` target, enable `Runtime`, and watch `Runtime.exceptionThrown`.
  A throw inside the handler's own `catch` block presents exactly this way, and
  #164 fixed one that hung every failing command.
- `gramgrab debug export` sets `saveAs: true`. The CLI still exits 0 at once
  with `status: started`, because the download has begun. A headed browser then
  waits on a native Save As dialog with the download `in_progress` and an empty
  filename. Headless has no dialog, so the download ends `interrupted` with
  `error: USER_CANCELED` and nothing lands in `$GRAMGRAB_VERIFY_DOWNLOADS`.
  Either way the exported bytes are the item's `data:application/json` URL.
  Read them from the service worker target. Ask for the newest JSON data URL,
  since the profile keeps download history from earlier runs:

  ```bash
  node $D eval "js/background.js" \
    "new Promise(r=>chrome.downloads.search({urlRegex:'^data:application/json',orderBy:['-startTime'],limit:1},([d])=>r(d?.url)))"
  ```

  The base64 payload must decode to the `debug get` report, byte for byte
  apart from `capturedAt`. Cancel a headed run's dialog with
  `chrome.downloads.search({state:'in_progress'})` plus `cancel`.
- Subcommands are separate argv entries. `gramgrab "history list"` is one
  argument and fails with `Unknown command: history list`, exit 2. Pass
  `history list` as two words. Piping the CLI into `head` hides this, because
  `$?` then belongs to `head`.
- The CLI resolves its endpoint at import time from `GRAMGRAB_IPC_PATH`, then
  `$XDG_RUNTIME_DIR/gramgrab-$UID.sock`, then
  `gramgrab-$UID/gramgrab.sock` under `$TMPDIR` on macOS or `/tmp` on Linux, or
  `\\.\pipe\gramgrab` on Windows.
  Source `session.env` in the same shell or you will silently talk to the
  developer's real browser.
- The native host refuses to steal a live socket, so two browser profiles cannot
  share one endpoint. That is why the launcher gives each session its own path.
