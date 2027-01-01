# CI

`.github/workflows/ci.yml` runs on every pull request. A new push cancels the older run.

| Job                              | What it does                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `check`                          | Format, lint, types, `fallow` and both browser builds                            |
| `test shard 1` to `test shard 4` | A quarter of the Vitest files each                                               |
| `test`                           | Passes only when every shard passed                                              |
| `package-tools (ubuntu-latest)`  | Packs the CLI and native host, verifies them and uploads `gramgrab-tools`        |
| `package-tools (macos-latest)`   | Runs `verify-tools.mjs` on that same bundle, which is also how releases are made |
| `package-tools (windows-latest)` | Same, including the `.cmd` launchers                                             |

## Required checks

The `Protect main` ruleset requires `check`, `test` and the three `package-tools` jobs. `test` runs
after the shards and passes only when all four did, so the number of shards can change without
touching the ruleset. It uses `always()` because GitHub skips it otherwise when a shard times out,
and counts a skipped check as a pass.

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
