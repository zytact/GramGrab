---
name: verify-gramgrab
description: Launch GramGrab for real and prove a change works. Starts a dedicated Chromium with the unpacked MV3 extension loaded, its own native-messaging registration, and its own IPC socket, then drives the popup/workspace surface over CDP and the gramgrab CLI over the local socket. Use when asked to run the extension, screenshot the popup, workspace, or Watches options page, confirm a fix in the real app, or verify the CLI bridge end to end.
---

# Verify GramGrab

GramGrab has two user-facing surfaces over one shared core: the MV3 extension
(popup, workspace, and Watches options page) and the `gramgrab` CLI, which reaches the extension
through a native host over a Unix socket, or a named pipe on Windows. This skill starts both against a
dedicated browser profile so a verification run never touches the developer's
own browser, socket, or `~/Downloads`.

Read `features/README.md` before deciding what a run has to cover. A proof that
drives one entry point is incomplete when the map lists others.

This skill lives twice, byte-identical, at `.agents/skills/verify-gramgrab/` and
`.claude/skills/verify-gramgrab/`, matching how `fallow` and `effect-ts` are
already carried in this repo. Commands below name the `.agents` path; the
scripts locate the repo root from their own location, so either copy runs.
**Edit one and copy it over the other in the same commit.** Two copies that
disagree about how to verify the app are worse than one.

## Launch

Every route runs the same `launch.sh`; only the one-time browser setup differs.
`launch.sh` failing with `No Chromium browser found` means the machine still
needs that setup.

| Machine | One-time setup | What `launch.sh` starts |
| --- | --- | --- |
| Linux desktop | Chromium on `PATH`, or Chrome for Testing | That browser, headed |
| No display (SSH, CI) | Either of the above | The same browser, headless, with the gaps in [Browser choice](#browser-choice) |
| Windows, from Git Bash or WSL | None. The first launch downloads Chrome for Testing | Windows Chrome for Testing, headless, on its own profile |

On Windows every script here drives Windows Chrome for Testing, with the same
commands and session variables. Run them in Git Bash, or in WSL. From PowerShell, call Git
Bash by path, since `bash` on `PATH` can be WSL's:
`& "C:\Program Files\Git\bin\bash.exe" -lc '<command>'`. Read
[windows.md](windows.md) when a Windows launch, sign-in, or cleanup fails, or a
run needs a visible window.

```bash
.agents/skills/verify-gramgrab/scripts/launch.sh
```

`session.env` records the choice as `GRAMGRAB_VERIFY_BROWSER` and
`GRAMGRAB_VERIFY_HEADLESS`.

It builds `extension/chromium`, writes a native-messaging manifest pointing at
`apps/native-host/bin/gramgrab-native-host.mjs`, and starts the browser with a
free CDP port and a session-local `GRAMGRAB_IPC_PATH`. On Windows the manifest
goes in the registry instead; [windows.md](windows.md#native-messaging) says how.

If the execution environment reaps background children when a command returns,
keep the launch shell alive in a persistent terminal with `launch.sh && cat`.
Retain that terminal until cleanup and close it afterward. Doctor must pass
before driving; `nohup` alone does not establish that the browser survived.

For browser-startup verification after a successful fresh launch, run cleanup
and then `launch.sh --restart` with the same profile. This keeps the service
worker registration, skips rebuilding, and refuses changed build bytes. A fresh
launch clears that registration, so it cannot establish `runtime.onStartup`
behavior. Use a fresh launch again after source changes.

Three directories, and the differences matter:

- `.local/verify-profile/` is the **browser profile, and it persists**. Sign-ins
  live here. Cleanup leaves it alone.
- `.local/verify/` is **run state**: the socket, the log, the session
  environment, and this run's downloads. Cleanup deletes all of it.
- `.local/verify-evidence/` holds **proofs, and nothing deletes them**.

On Windows the profile and downloads live under `%LOCALAPPDATA%` instead, as
[windows.md](windows.md#where-things-live) lists.

Everything this skill writes goes under `.local/`, which `.gitignore` already
ignores as a whole. A verification run therefore leaves `git status` clean, and
no path here needs its own ignore rule.

Keep it that way. `.local/verify-profile/` contains live Instagram and WhatsApp
session cookies, so committing it would publish working credentials. If that
directory ever shows up in `git status`, something removed the ignore rule;
restore it rather than reaching for `git add -f` or a narrower pattern.

Readiness is the native host endpoint answering at `$GRAMGRAB_IPC_PATH`. The
extension's service worker calls `connectNative` on startup, so the endpoint
existing proves the extension loaded and native messaging is wired. The script
waits for it and fails loudly after 30 seconds.

### The worker you launch is the code you built

Chromium caches the extension's service worker script in the profile and does
not re-read it just because the unpacked directory changed. A rebuilt extension
runs the previous worker, so a fix reads as "still broken" when it was never
loaded. This cost one real debugging session: `inspect` kept hanging after the
hang was fixed.

`launch.sh` removes `Default/Service Worker` before starting the browser, which
forces the re-read. It costs no sign-in, because Instagram's session is in
`Default/Cookies` and the WhatsApp Web link is in `Default/IndexedDB`.

Two things follow. Do not remove `ScriptCache` on its own: that leaves a
registration pointing at a script that is gone, and the worker fails to start
with `DidStartWorkerFail` in `browser.log`. And do not reach for
`chrome.runtime.reload()` from a driven page; on an unpacked extension it can
leave the extension `DISABLED`, which `doctor.mjs` then reports.

When a source change must be proven live and you suspect the worker anyway,
read the built file back out of the running browser rather than trusting the
build:

```bash
grep -l 'YOUR_MARKER' extension/chromium/js/*.js   # the build splits code into chunks
node $D eval "js/background.js" \
  "fetch(chrome.runtime.getURL('js/CHUNK.js')).then(r=>r.text()).then(t=>t.includes('YOUR_MARKER'))"
```

Probe the chunk `grep` named. Shared code such as the Instagram protocol config
lands in a chunk like `attention.js`, so probing `background.js` reads `false`
for code that is loaded.

Every later command needs the session variables:

```bash
cd "$(git rev-parse --show-toplevel)" && . ./.local/verify/session.env
```

That exports `GRAMGRAB_CDP_PORT`, `GRAMGRAB_EXT_ID`, `GRAMGRAB_IPC_PATH`,
`GRAMGRAB_VERIFY_DOWNLOADS`, `GRAMGRAB_VERIFY_HEADLESS`, and the browser PID.

### Browser choice

`launch.sh` resolves `GRAMGRAB_BROWSER` first, then `chromium`, and the newest
Chrome for Testing under `~/.cache/gramgrab-verify-browser/`. On Windows it uses
`GRAMGRAB_BROWSER` or Chrome for Testing, as [windows.md](windows.md) says.
**Google Chrome 137 and newer ignore `--load-extension`**, so the script refuses
to start it and tells you to pick another binary. Chromium and Chrome for
Testing honour the switch. Never point it at a daily browser.

```bash
GRAMGRAB_BROWSER=chromium .agents/skills/verify-gramgrab/scripts/launch.sh
```

A machine with none of those can download Chrome for Testing
without root:

```bash
vp dlx @puppeteer/browsers install chrome@stable --path ~/.cache/gramgrab-verify-browser
```

Ubuntu lacks `libnss3`, which Chrome for Testing needs, so a person runs
`sudo apt install libnss3` once. `launch.sh` names any missing library before
starting instead of timing out on the CDP port. Prefer Chrome for Testing to a
Chromium snapshot from the same tool: snapshots cannot play H.264 or AAC, so
Instagram video previews read `No preview available` and frame export fails.

The browser runs headed when `DISPLAY` or `WAYLAND_DISPLAY` is set. An agent shell
on a GNOME desktop may inherit neither. Pass `DISPLAY=:0` and `XAUTHORITY` set
to the `/run/user/$UID/.mutter-Xwaylandauth.*` file with `GRAMGRAB_HEADLESS=0`;
`WAYLAND_DISPLAY` alone fails with `Missing X server or $DISPLAY`.
`GRAMGRAB_HEADLESS=1` forces `--headless` in a 1280x900 window, and it is the
default without a display. Headless loads the extension, starts the native
host, captures screenshots, and runs every export mode, Frame included. Human
checkpoints need a window. `signin.sh` always launches headed.

The runner's minimized window reports `document.visibilityState` `hidden`,
headed or headless, and Chromium never loads a `<video>` in a hidden page that
has not played media. Frame export decodes with WebCodecs for that reason (#340).
A runner `<video>` stuck at `readyState` 0 means that route came back.

### Signing in

Instagram acquisition needs a session, and WhatsApp capture needs a linked
WhatsApp Web. Both are one-time human steps against the persistent profile:

```bash
.agents/skills/verify-gramgrab/scripts/signin.sh
# sign in to Instagram, link WhatsApp Web, then:
.agents/skills/verify-gramgrab/scripts/cleanup.sh
```

Every later `launch.sh` reuses those sessions. Instagram's `sessionid` is
long-lived, so this holds for weeks until Instagram expires it, you log out, or
an account checkpoint fires. Then run `signin.sh` again.

Verified: a cookie written seconds before teardown is on disk after
`cleanup.sh` and readable by the page after the next `launch.sh`.

`GRAMGRAB_PROFILE=<dir>` points at a different profile, which is how you keep a
second account. Never point it at the developer's real browser profile: a
running browser that already holds a profile takes the launch over instead of
starting a second instance, so `launch.sh` refuses a profile whose
`SingletonLock` names a live process.

A git worktree starts with no `node_modules`, so run `vp install` before
`launch.sh`. It also starts with no `.local/verify-profile/`. To reuse another
checkout's sign-ins, copy that profile into this worktree while no browser holds
it, leaving out its lock files:

```bash
mkdir -p .local/verify-profile
rsync -a --exclude 'Singleton*' --exclude 'Default/Service Worker' \
  "$OTHER_CHECKOUT/.local/verify-profile/" .local/verify-profile/
```

The copy carries that profile's extension storage, Watches and request ledger
included, so read the state you inherited before treating it as this run's.

On Windows the profile lives under `%LOCALAPPDATA%`, one per checkout, and a
new worktree's first `launch.sh` seeds it from the sign-ins the last `signin.sh`
saved. Skip the copy above. [windows.md](windows.md) has the details.

## Doctor

```bash
node .agents/skills/verify-gramgrab/scripts/doctor.mjs
```

Read-only. Six checks, non-zero exit if any fails:

- session file present
- launched PID still alive
- CDP port answering, with the browser build string
- the extension is loaded and `ENABLED`, at the version `scripts/manifest.mjs`
  generates (catches driving a stale `extension/chromium`)
- the socket exists and is owner-only `0600`, or on Windows the named pipe
  accepts a connection
- `gramgrab status` round trips and reports `compatible: true`

Run it first whenever anything looks off. The last check is the whole chain in
one line: CLI, socket, native host, native messaging, service worker.

## Drive

### The extension UI

`scripts/drive.mjs` is a dependency-free CDP client. It reads
`GRAMGRAB_CDP_PORT` from the environment, or takes `--port` first.

```bash
D=.agents/skills/verify-gramgrab/scripts/drive.mjs

node $D targets                                   # every debuggable target
node $D open "chrome-extension://$GRAMGRAB_EXT_ID/popup.html?surface=workspace"
node $D activate "popup.html?surface"             # bring a page to the front
node $D close-tab "options.html"                  # close a page as a person would; `close` shuts the browser
node $D action "web.whatsapp.com"                 # open the toolbar popup on that tab, granting activeTab
node $D type  "popup.html" "#source-url" "https://www.instagram.com/p/SHORTCODE/"
node $D blur  "popup.html" "#source-url"
node $D click "popup.html" ".fetch-row button"
node $D key   "options.html" Tab                  # browser keyboard input to the focused element
node $D key   "popup.html?surface" shift+ArrowRight  # Tab, Enter, or an arrow; shift+ holds Shift
node $D drag  "popup.html?surface" ".crop-handle.se" -40 -60  # real pointer drag by CSS pixels
node $D upload "options.html" 'input[type=file]' .local/verify/watches.json  # choose a file
node $D text  "popup.html"                        # innerText of the first match
node $D wait  "popup.html" "items found" 15000     # poll until text appears
node $D eval  "popup.html" "document.querySelector('.url-input').value"
node $D shot  "popup.html" .local/verify-evidence/run/workspace.png
node $D shot  "options.html" .local/verify-evidence/run/row.png ".opt-health-row"  # cropped to one element
```

The toolbar popup itself closes as soon as focus moves, so drive `popup.html`
as an ordinary tab instead. Opened plain it is the popup surface; opened with
`?surface=workspace` the same React root turns on workspace behaviour, which
`src/workspace/use-workspace-surface.ts` reads from that parameter. A target whose
URL ends with the match wins, so `popup.html` selects the plain popup and
`popup.html?surface` the workspace even when both tabs are open. Otherwise the
first page whose URL contains the match wins. A fetch adds `&source=...` to the
workspace URL, so after one, `popup.html?surface` is only unambiguous while a
single workspace tab is open.

`click` supplies a CDP user gesture so a button can request optional notification
permission. Accept the browser's permission prompt if it appears. A plain `eval`
does not supply that gesture. Each target keeps one global scope across `eval`
calls, so a second top-level `const c` fails with `Identifier 'c' has already
been declared`. Wrap multi-statement expressions in `(() => { ... })()`.

Icon buttons carry their name in `aria-label` or visually hidden text, so the
fetch arrow still reads `Fetch Media` and an inbox row's arrow still reads
`Download`. `drive.mjs text` and `wait` match case exactly.

The popup is 400x600. A tab shows it in the top left corner of a wider page, so
crop its screenshots with the selector `.app.popup`. Chromium does not decode images in a page behind another, so bring a
page to the front before a screenshot.

Prefer these handles, which the source owns and tests already depend on:

| Target               | Handle                                             |
| -------------------- | -------------------------------------------------- |
| Instagram URL field  | `aria-label="Instagram source URL"`, `#source-url` |
| Fetch button         | `.fetch-row button`                                |
| Instants button      | `.instants-btn`                                    |
| Popup navigation     | `.app-navigation button`, text `Home`, `WhatsApp`, `Watches`, `History`; the workspace has no `WhatsApp` |
| Home rings           | `.watch-ring`, arc `.ring` style `--remaining`      |
| Back from results    | `aria-label="Back to home"`                         |
| Open or focus the workspace | `aria-label="Open in tab"` / `Go to tab`      |
| Media grid           | `.media-item`, `.media-open` opens an item, `.item-checkbox` selects it |
| Opened item          | `.media-stage`, its preview `.stage-media`, `aria-label="Show all items"` returns to the grid |
| Download             | `.download-button`                                 |
| Failure code readout | `.download-attempt-summary code`                   |
| Watch profile link   | `a.opt-profile-link`                              |
| Watch entry link     | `a.opt-entry-link`                                |
| Inbox row thumbnail  | `.opt-thumb img`, count `.opt-thumb-count`        |
| Inbox row            | `.opt-entry`; its preview button `.opt-peek`        |
| Inbox row download   | `.opt-entry button[title="Download"]`, remove `button[title="Remove"]` |
| Inbox preview        | `.inbox-peek`                                      |
| Selection bar        | `[role=toolbar][aria-label="Selected inbox entries"]` |
| Undo toast           | `.opt-toast` (`role=status`), button `Undo`       |
| Diagnostics dialog   | `#diagnostics-dialog-title`                        |
| Watch check problem  | `.opt-health-row.opt-health-problem`               |
| Watch header, Check now | `.opt-feed-body > .opt-row.opt-between` (bare `.opt-row.opt-between` matches the sidebar footer first) |
| Watch diagnostics    | button text `Preview diagnostics`, `pre.diagnostics-preview` |
| Watches file import  | `input[aria-label="Watches file"]`, link `.opt-foot-link` |
| Login picker         | `#instagram-login`                                 |
| Link a second login  | `.login-link-entry`                                |
| Logins control       | `.opt-logins-summary`; click it to open            |
| Link and Unlink      | `.opt-logins button`, inside the open control      |
| Needs you and Inbox  | `.opt-views button`                                |
| Watch row (sidebar)  | `button.opt-item`, match `.opt-clamp` text `@name` (the row's text starts with the Avatar initial) |
| Add Watch            | `.opt-list-head button` (`+ Add`)                  |
| Next check, storage  | `.opt-list-foot summary`; click it to open         |
| Hold banner          | `.opt-feed-body > .opt-banner`, its time `span[title]` |
| Watch owner tag      | `.opt-owner`, filter `.opt-filter button`          |
| Move a Watch         | `.opt-inspector button`, text `Move to Main (@name)` |
| Watch search         | `.opt-search` (`Search Watches`)                   |
| All inbox filters    | `.opt-chip-filter[aria-label="Account"] button`, `.opt-chip-filter[aria-label="Media type"] button` |
| WhatsApp panel       | `#whatsapp-title`, `#whatsapp-capture-title`, its button `.capture-shell > .btn` |

Anything gated on the _active tab_ needs the real toolbar popup. A popup
opened as a tab is itself the active tab, so `tabs.query({active: true,
currentWindow: true})` from it returns the popup. `node $D action <match>`
opens the toolbar popup on the matching tab through CDP
`Extensions.triggerAction`, which grants `activeTab` like a click on the icon.
WhatsApp capture depends on it; see `features/whatsapp-status.md`.

The service worker is a drivable target too, which is the fastest way to read
browser state the UI does not show. Name it `js/background.js`: Chrome for
Testing 155 ships a component extension whose worker is also `background.js`,
and a bare `background.js` match lands there, where `chrome.cookies` is
undefined.

```bash
node $D eval "js/background.js" \
  "new Promise(r=>chrome.downloads.search({},d=>r(JSON.stringify(d.map(x=>({f:x.filename,s:x.state}))))))"
```

### The CLI

Run the CLI from source so it reflects the working tree, with the session socket
in the environment:

```bash
. ./.local/verify/session.env
node apps/cli/bin/gramgrab.mjs status
node apps/cli/bin/gramgrab.mjs history list
node apps/cli/bin/gramgrab.mjs debug get
node apps/cli/bin/gramgrab.mjs inspect https://www.instagram.com/p/SHORTCODE/ --json
```

A terminal result is the command's result or its rejection. Exit codes carry
meaning: 0 full success, 1 rejection or a partial item failure, 2 no terminal
result. Refused arguments are one way to get exit 2. `--json` puts progress on
stderr and the terminal result as one JSON object on stdout.

## Evidence

Write proofs to `.local/verify-evidence/<UTC timestamp>/` and name the directory
in your report. Cleanup never touches it, and `.gitignore` covers it, so
evidence stays local: it outlives the run without ever becoming a commit.

That cuts both ways. Screenshots of a signed-in session show real account
content, so quote a filename, a failure code, or a number in a PR rather than
attaching the image. If a proof has to travel, copy that one file out
deliberately and look at what is in frame first.

```bash
EV=.local/verify-evidence/$(date -u +%Y%m%dT%H%M%SZ) && mkdir -p "$EV"
node $D shot "popup.html" "$EV/workspace.png"
node apps/cli/bin/gramgrab.mjs status > "$EV/cli-status.json"
node .agents/skills/verify-gramgrab/scripts/doctor.mjs > "$EV/doctor.txt"
```

Proof standards for this repo:

- Drive the real user path. Type into `#source-url` and click the fetch button;
  do not call a React setter or post a message the UI would never send.
- Capture the action and the resulting state, not only the end screen. A
  screenshot before and after the click beats one screenshot.
- Check side effects next to what is visible. Accepted downloads land in
  `$GRAMGRAB_VERIFY_DOWNLOADS`; confirm the file exists, its size, and its
  filename, since filename construction is real logic with its own regressions.
  History is state: `gramgrab history list` after a download.
- Do not mock Instagram. The extension already isolates the network at
  `src/effect/`; a fixture proves the decoder, and `vp test run` covers that.
  This skill exists for what fixtures cannot show.
- `gramgrab debug export` asks for a native Save As dialog (`saveAs: true` in
  `background.ts`). Headed, the download waits `in_progress` for a human;
  headless, it ends `interrupted` with no file. Read its bytes from the
  download item's data URL as [CLI bridge](features/cli-bridge.md) shows. Every
  media download uses `saveAs: false` and completes on its own.

Downloads are isolated by writing `download.default_directory` into the
profile's `Preferences` on every launch, not only the first, because Chromium
rewrites that file on exit. Do not reach for CDP
`Browser.setDownloadBehavior`: it renames files to `download.<ext>` and destroys
exactly the filename evidence worth capturing.

## Cleanup

```bash
.agents/skills/verify-gramgrab/scripts/cleanup.sh
```

Closes the browser over CDP, then removes `.local/verify/` with the socket, log,
and this run's downloads. The profile at `.local/verify-profile/` and the
evidence under `.local/verify-evidence/` both survive. On Windows cleanup also
removes the downloads under `%LOCALAPPDATA%`, and refuses a session that the
other shell, WSL or Git Bash, launched.

Teardown asks the browser to close rather than signalling it, because Chromium
batches cookie writes and only flushes them on a real exit. A `kill` here
silently discards a sign-in made in the last half minute, which was measured,
not assumed. Signals stay as the fallback for a wedged process, and that path
warns when it fires.

Run cleanup after a failed attempt too, so a broken run does not strand a
browser or a socket. `launch.sh` refuses to start while a session file exists.

To throw the sign-ins away and start clean:

```bash
.agents/skills/verify-gramgrab/scripts/cleanup.sh --reset-profile
```

That only ever deletes the default `.local/verify-profile/`. A directory named
through `GRAMGRAB_PROFILE` belongs to whoever named it and is never removed.

Two side effects worth knowing. `launch.sh` rebuilds `extension/chromium`, and
any other browser that loaded that same directory unpacked will pick up the new
build. That is a rebuild, not a data change, but it can surprise someone using
the extension in another window. It also drops the verify profile's service
worker registrations, so the first page load of any site in that profile
re-registers its worker. Sign-ins are unaffected.

## Helpers

All are executable and take no arguments beyond what is shown above.

| Script               | Purpose                                                                |
| -------------------- | ---------------------------------------------------------------------- |
| `scripts/launch.sh`  | Build and start the browser; `--restart` preserves an unchanged build                     |
| `scripts/signin.sh`  | Launch with Instagram and WhatsApp Web open for a one-time sign-in     |
| `scripts/doctor.mjs` | Six read-only health checks, non-zero exit on any failure              |
| `scripts/drive.mjs`  | CDP client for opening, activating, closing, opening the toolbar popup, typing, clicking, pressing keys, dragging, choosing files, reading, and capturing pages |
| `scripts/throttle.mjs` | Answer the worker's matching Instagram requests with a status such as 429 |
| `scripts/ipc-isolation.mjs` | Prove the native host routes each event to its own client and survives a frame over 1 MB |
| `scripts/cleanup.sh` | Close the browser, remove run state, keep the profile and evidence     |

For Watches, `scripts/watch-smoke.mjs` drives the packaged CLI and options page.
Its arguments and evidence rules live in [features/watches.md](features/watches.md).
`scripts/watch-fixtures.mjs seed [COUNT] | remove` adds or removes paused local
fixture Watches for the long-list layout recipe in the same file.
`scripts/watch-problem.mjs hold | seed CODE [REASON] | remove | quiet | release`
holds Watch work and seeds a Posts check problem on the `instagram` Watch for the
Check problem recipe.
`scripts/watch-avatar.mjs seed | remove` adds or removes a paused fixture Avatar Watch with
one exportable inbox entry for the Inbox preview recipe.
`scripts/watch-filters.mjs seed | remove` adds or removes a paused fixture `creators` Watch
with a Photo and a Carousel for the Inbox filters and Bulk removal recipes.
`watch-fixtures.mjs` and `watch-filters.mjs` take the viewer from an existing Watch or,
on a profile with none, from the session's verified viewer, so open the Watches page
signed in once before seeding.
`scripts/watch-seen.mjs seed [DAYS] | read | remove` adds, reads, or removes a paused
fixture Watch of the `instagram` account for the Fetched media is seen recipe.
