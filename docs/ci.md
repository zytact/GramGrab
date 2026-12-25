# CI

`.github/workflows/ci.yml` runs on every pull request. A new push cancels the older run.

| Job                              | What it does                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `check`                          | Format, lint, types, `fallow` and both browser builds                            |
| `test shard 1` to `test shard 4` | A quarter of the Vitest files each                                               |
| `package-tools (ubuntu-latest)`  | Packs the CLI and native host, verifies them and uploads `gramgrab-tools`        |
| `package-tools (macos-latest)`   | Runs `verify-tools.mjs` on that same bundle, which is also how releases are made |
| `package-tools (windows-latest)` | Same, including the `.cmd` launchers                                             |

## Required names that run nothing

The `Protect main` ruleset requires `fallow`, `build (chromium)` and `build (firefox)`. `check` does
that work now, so those three jobs only exist to keep the names. They are skipped when `check`
passes, which GitHub counts as a pass, and fail when it doesn't. To delete them, first remove the
three names from Settings → Rules → Rulesets → Protect main → Require status checks to pass.

`test` works the same way for the four shards. It has to stay, because nothing else makes the shards
required.

Vitest splits shards by path hash, which put the slowest files together. `vitest.config.ts` sorts the
files by size and deals them out in turn instead, so every file lands in exactly one shard.

## Cache

`.github/actions/setup` keeps Vite+, Node.js, pnpm and every `node_modules` in one cache entry. Its
key holds their exact versions and the lockfile hash, with no fallback key, so a hit skips the
install. `check` still runs `vp install --frozen-lockfile` to confirm that the lockfile matches every
`package.json`. A pull request can only read its own entries and `main`'s, so `warm-cache.yml` saves
one on each push to `main`.

`check` clones the full history without a sparse checkout. A sparse checkout is also a blobless
clone, and `fallow` then downloads old files one at a time for minutes.
