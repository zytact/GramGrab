# Release artifacts

Building what people install. The live harness runs unpacked Chromium, so this
entry owns the browser and CLI packages that path does not exercise.

## Coverage

- Chromium and Firefox extension builds.
- Manifest policy checks for both outputs.
- Chromium CRX and Firefox XPI packaging.
- CLI and native-host bundles under `artifacts/`.
- Package contents and source-tree cleanliness.

## Driving it

Two commands need more than the repo. `package:chromium` signs with the release
key at `~/.config/gramgrab-release/chromium.pem`, or `CHROMIUM_CRX_KEY_FILE`, and
stops when it is missing. `package:firefox` shells out to `zip`, which a fresh
Ubuntu or WSL install lacks. Record a missing key or `zip` as an unreachable
prerequisite, not a build failure.

```bash
vp run build
vp run verify:whatsapp-packages
vp run package:chromium
vp run package:firefox
vp run package:tools
```

Inspect `extension/chromium/gramgrab.crx`, `extension/firefox/gramgrab.xpi`, and
the files under `artifacts/`; confirm each is non-empty. A fresh verification
launch rebuilds the unpacked Chromium directory and removes its earlier CRX.
Re-run packaging after the live session before checking release artifacts.
The browser packages must contain their manifest, popup, runner, background worker, controller,
icons, license, and third-party notices. Run the packaged CLI against the
verification session rather than using the source entry point for this check:

```bash
node artifacts/gramgrab.mjs help
node artifacts/gramgrab.mjs status --json
(cd artifacts && sha256sum --check SHA256SUMS)
```

For an icon change, compare the built PNGs with the source, then screenshot the
extension's page, which shows the icon the running browser loaded. Headless has
no toolbar, so toolbar rendering needs a headed window.

```bash
for browser in chromium firefox; do
  for size in 16 48 96; do
    cmp "apps/extension/icons/icon-$size.png" "extension/$browser/icons/icon-$size.png"
  done
done
node $D open "chrome://extensions/?id=$GRAMGRAB_EXT_ID"
node $D shot "chrome://extensions" "$EV/extension-page.png"
```

## What proves it works

- All five commands exit 0.
- Chromium and Firefox manifests select the correct background form and version,
  and declare the README's browser floors: `minimum_chrome_version` `111` and
  Gecko `strict_min_version` `115.0`.
- `verify:whatsapp-packages` confirms there is no content script or WhatsApp
  host permission in either build, and that `js/whatsapp-controller.js` parses
  as a classic script with no static or dynamic `import`.
- After an icon change, `cmp` prints nothing for either build and the extension's
  page shows the new icon.
- The packaged CLI prints help and completes a compatible status round trip.
- `git status --short` contains no generated artifact outside ignored output
  directories and no unexpected source changes.

## Environment boundary

A Linux run proves the Linux native-host registration used by `launch.sh`. It
does not prove Windows registry installation, macOS manifest placement, Firefox
native messaging, store installation, or browser signing. Record those as
environment-specific release checks when they matter. A successful local build
is not evidence that another operating system installed the host.
