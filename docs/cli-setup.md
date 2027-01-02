# CLI setup and compatibility

The GramGrab CLI talks only to the browser extension. The browser starts the native host, and the
native host exposes a per-user local endpoint to the CLI. Instagram credentials and media fetching
remain inside the browser extension.

## Compatibility targets

| Operating system | Chromium                        | Firefox                         | Local endpoint                                                                             |
| ---------------- | ------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------ |
| Linux            | Verified                        | Implemented, manual run pending | `$XDG_RUNTIME_DIR/gramgrab-UID.sock`, falling back to `/tmp/gramgrab-UID/gramgrab.sock`    |
| macOS            | Implemented, manual run pending | Implemented, manual run pending | `$XDG_RUNTIME_DIR/gramgrab-UID.sock`, falling back to `$TMPDIR/gramgrab-UID/gramgrab.sock` |
| Windows          | Verified                        | Implemented, manual run pending | `\\.\pipe\gramgrab`                                                                        |

Node.js 22.18+ or 24.2+ is required. The extension, CLI, and native host must use the same protocol
version.

## Install and update (Linux and macOS)

```sh
curl -fsSL https://github.com/zytact/GramGrab/releases/latest/download/install.sh | sh
```

The installer verifies `gramgrab-tools.tar.gz` against the release's `SHA256SUMS`, unpacks it to
`~/.local/share/gramgrab/versions/VERSION`, points `~/.local/share/gramgrab/current` at it, and
links `~/.local/bin/gramgrab`. It writes filled native-host manifests to
`~/.local/share/gramgrab/chromium.json` and `firefox.json`, whose host path goes through `current`.
`$XDG_DATA_HOME/gramgrab` replaces `~/.local/share/gramgrab` when that variable is set.
Register the one for your browser once, as shown in the installer's output. Registration survives
every update.

`gramgrab update` runs the latest release's installer. Restart the browser afterwards so it starts
the new native host. The installer keeps the previous version and removes older ones. To install a
specific release, set `GRAMGRAB_RELEASE_URL=https://github.com/zytact/GramGrab/releases/download/vX.Y.Z`.

Once per UTC day, the first command to run checks GitHub for a newer release and, if there is
one, ends with `Update available: 1.1.0 → 1.2.0. Run "gramgrab update".` on stderr, even when the
command itself fails. The check waits at most 1.5 seconds. Its answer is cached in
`~/.cache/gramgrab/update-check.json`, or under `$XDG_CACHE_HOME/gramgrab` when that is set, and
a per-day claim file there makes overlapping commands ask GitHub only once. `--json` runs, stderr
that is not a terminal, and `gramgrab update` itself skip it.

`gramgrab status` warns when the extension and native host versions differ.

## Portable artifacts

Run `vp run package:tools` to create the self-contained Node.js distribution under `artifacts/`.
The directory contains the `gramgrab.mjs` CLI, the `gramgrab-native-host.mjs` host, their shared
hashed bundle, native-host manifest templates, and `SHA256SUMS`. Copy the entire directory because
both entry points import the shared bundle. CI builds and launches this distribution on Linux,
macOS, and Windows and publishes one workflow artifact per operating system.

On Windows, use `gramgrab.cmd` and point the native-host manifest at
`gramgrab-native-host.cmd`. On Linux and macOS, use the executable `.mjs` entry points. If an
archive tool discarded Unix permissions, restore them with
`chmod 755 gramgrab.mjs gramgrab-native-host.mjs`.

## Manual native-host registration

1. Install dependencies with `vp install`.
2. Replace `__GRAMGRAB_NATIVE_HOST_PATH__` in the matching template under `artifacts/` with the
   absolute path to `artifacts/gramgrab-native-host.mjs`, or
   `artifacts/gramgrab-native-host.cmd` on Windows. When running from source, use the templates and
   host entry point under `apps/native-host` instead.
3. Register the completed manifest using the browser and operating-system location below. The
   Chromium template already allows the pinned extension ID `jimjajkoinlnejbiekiaifojpnonfnff`.
4. Reload the extension, then run `artifacts/gramgrab.mjs status`.

Automatic registration is intentionally not performed. Registration locations and policy differ
between browser channels and managed devices, so installation remains an explicit administrator or
user action.

### Registration locations

| System  | Chromium                                                                                                                             | Firefox                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Linux   | `~/.config/google-chrome/NativeMessagingHosts/dev.zytact.gramgrab.json`                                                              | `~/.mozilla/native-messaging-hosts/dev.zytact.gramgrab.json`                                                                  |
| macOS   | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.zytact.gramgrab.json`                                          | `~/Library/Application Support/Mozilla/NativeMessagingHosts/dev.zytact.gramgrab.json`                                         |
| Windows | Set the default value of `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.zytact.gramgrab` to the manifest's absolute path | Set the default value of `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\dev.zytact.gramgrab` to the manifest's absolute path |

Chromium derivatives use vendor-specific directories or registry roots. Use that browser's native
messaging documentation for channels other than Google Chrome. For example, Helium on Linux uses
`~/.config/net.imput.helium/NativeMessagingHosts/dev.zytact.gramgrab.json`.

## Protocol migration policy

Protocol versions are exact compatibility boundaries. A participant must reject an unsupported
version with `PROTOCOL_VERSION_UNSUPPORTED`; it must not guess, silently downgrade, or partially
decode a newer command. Additive and breaking wire changes both require a new protocol version,
updated participant decoders, shared compatibility fixtures, and an extension/native-host/CLI
release produced from the same revision.

Protocol 8 adds `WatchIdSelector`, so any signed-in login can change, pause, resume, or delete any
Watch by its Watch ID, and `WatchMove` (`gramgrab watch move`) to move Watches between logins.
Update the extension, native host and CLI together. A protocol 7 CLI or extension talking to a
protocol 8 peer receives `PROTOCOL_VERSION_UNSUPPORTED` instead.

Protocol 7 replaces `WatchListResult.otherLoginWatchCount` with `heldWatches`, the Watches no
signed-in login can check, each with its owner (`linked` or `other`). Update the extension, native
host and CLI together. Protocol 6 participants receive `PROTOCOL_VERSION_UNSUPPORTED` instead of a
list without those Watches.

Protocol 6 adds the optional `crop` on `ExportOperation` and `HistoryEntry`, plus the
`CROP_FAILED` failure code. Update the extension, native host and CLI together. A protocol 5
extension would drop a plan's crop and download the item uncropped, so it answers
`PROTOCOL_VERSION_UNSUPPORTED` instead.

Protocol 5 adds the optional `login` (`main` or `linked`) on `Request`, which `--login` sets, plus
the `IG_LINKED_LOGIN_MISSING` and `IG_LINKED_LOGIN_ENDED` failure codes. Update the extension,
native host and CLI together. A protocol 4 extension would run a linked-login request as the main
login, so it answers `PROTOCOL_VERSION_UNSUPPORTED` instead.

Protocol 4 adds `DiscoverySummary.instagramUrl`, the Instagram page that shows a Watch entry.
Update the extension, native host and CLI together. Protocol 3 participants receive
`PROTOCOL_VERSION_UNSUPPORTED` instead of a summary without its page.

Protocol 3 adds `WatchSchedule.cappedUntil`, the earliest time a Watch request can resume while
the hourly request cap is full. Update the extension, native host and CLI together. Protocol 2
participants receive `PROTOCOL_VERSION_UNSUPPORTED` instead of a partially decoded schedule.

## Troubleshooting

- `IPC_UNAVAILABLE` or a connection error means no browser-started native host owns the endpoint.
  Confirm registration, keep the extension enabled, and reload the browser.
- `Another GramGrab native host already owns ...` means another browser profile is active. Close
  the other profile before starting this one. The host never deletes a live profile's socket.
- `PROTOCOL_VERSION_UNSUPPORTED` means the installed pieces came from different releases. Update
  the extension, CLI, and native host together.
- A five-second timeout applies while waiting for the extension to accept a request, and a
  30-minute deadline bounds accepted work. Ctrl+C, process termination, client disconnect, and the
  terminal deadline propagate correlated cancellation to the extension. Runner-backed work closes
  its runner surface and worker. A browser download that was already accepted by the browser cannot
  be recalled.
- On Unix, stale socket files are removed only after a connection probe proves that no host is
  listening. The live socket is owner-only (`0600`) and is removed during normal shutdown.
- Without `$XDG_RUNTIME_DIR`, which macOS never sets, the host creates `gramgrab-UID` as a `0700`
  directory and listens inside it. On macOS that directory sits in the per-user `$TMPDIR`, so a
  CLI started where `TMPDIR` is unset, such as an ssh session, looks in `/tmp` instead and reports
  `IPC_UNAVAILABLE`. Run it from a local terminal, or set `TMPDIR` to the value the desktop session
  uses. On Linux it is always `/tmp`, whatever `TMPDIR` says.
- A CLI and native host from releases on either side of this fallback change look in different
  places when `$XDG_RUNTIME_DIR` is unset. `gramgrab update` installs both together.
- `GramGrab refuses ...` means another user owns the socket, or its directory is not one that only
  you own and can write. The host and the CLI both stop there rather than trust it. Check who owns
  the path, then remove it or move `GRAMGRAB_IPC_PATH` into a directory only you can write.

Set `GRAMGRAB_IPC_PATH` only for development or isolated tests when a non-default endpoint is
required.
