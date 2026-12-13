# AGENTS.md

## Project

GramGrab resolves Instagram and WhatsApp media into items a person can inspect and download. It ships as a Chrome/Firefox MV3 extension plus a local CLI bridge.

- `apps/extension` - popup, Watches options page, background worker, runner document, WhatsApp page controller
- `apps/cli` and `apps/native-host` - terminal access to the same operations, bundled by `vp pack` into `artifacts/`
- `packages/protocol` - wire contracts shared by extension, CLI, and native host

## Page access

The manifest declares no content scripts and no WhatsApp host permission. `apps/extension/scripts/verify-whatsapp-package.mjs` enforces both against built output, so treat them as fixed. Page execution still happens two ways:

- **WhatsApp controller.** The popup drives a capture session (`whatsapp/capture.ts`), which calls `scripting.executeScript` to inject `js/whatsapp-controller.js` into the top frame of the active tab in the `ISOLATED` world, then speaks a bounded chunk protocol to it over a `tabs.connect` port. One invocation, one capture, under `activeTab`. See `docs/adr/0001-activetab-for-whatsapp-page-access.md`. Just before the controller, it injects a one-request page reader (`whatsapp/page-reader.ts`) into the `MAIN` world, because `/stream/` video URLs are served only by WhatsApp's service worker, which isolated-world requests skip. See `docs/adr/0011-whatsapp-stream-media-through-a-page-world-reader.md`.
- **Runner document.** Frame extraction and silent-video re-encode need DOM and media APIs a service worker lacks, so the background worker opens `runner.html` in a minimized popup window (`getRunner` in `background.ts`) and sends it a `RUN_EXPORT` message. `src/runner.ts` executes the plan and reports back with `RUNNER_READY` and `RUNNER_PROGRESS`.

## Commands

Scripts live in the root `package.json` and run through `vp run <script>`. The ones worth knowing:

```bash
vp run build              # both targets → extension/{chromium,firefox}/
vp run dev                # chromium watch (dev:firefox for the other target)
vp run verify:whatsapp-packages   # manifest policy checks against built output
vp run package:chromium   # CRX (generates/uses chromium.pem key)
vp run package:firefox    # XPI
vp run package:tools      # vp pack → artifacts/ for the CLI and native host
```

Use Vite+ as the primary workflow surface: prefer `vp` commands over package-manager wrappers.

## WhatsApp acquisition

`apps/extension/src/whatsapp/` acquires one **Visible Status** at a time and hands the bytes to an edit session that edits and exports like any other media. Its privacy constraints are binding on every change: `docs/whatsapp-privacy.md` is the contract, `docs/adr/0001`, `0002` and `0010` record why. Load those before touching this path. The invariants that most often get broken by accident:

- Page reach is `activeTab` plus `scripting`. A WhatsApp host permission, persistent or optional, is out.
- WhatsApp diagnostics are a distinct structural-only type that cannot hold a URL, name, or identifier.
- A WhatsApp history entry is a receipt, not a handle: no re-download affordance, no display name.

Files: `contracts.ts` (Effect schemas for the port protocol), `controller-runtime.ts` (page side), `page-reader.ts` (`MAIN`-world reader for service-worker media), `capture.ts` (extension side), `limits.ts` (bounds), plus `export.ts` (edited exports through the shared frame, rotation, crop and video paths) and `mode.ts`.

Synthetic tests are authoritative for every extension-owned boundary; `docs/whatsapp-boundary-coverage.md` maps boundary to test. `docs/whatsapp-live-verification.md` is the agent-run procedure for browser facts tests cannot establish.

## Vendored Repositories

This project vendors external repositories under `.repos/`.

- Use vendored repositories as read-only reference material when working with related libraries
- Prefer examples and patterns from the vendored source code over generated guesses or web search results
- Do not edit files under `.repos/` unless explicitly asked
- Do not import from `.repos/` - application code should continue importing from normal package dependencies
- When writing Effect code, inspect `.repos/effect/` for examples of idiomatic usage, tests, module structure, and API design. Treat it as the source of truth for Effect patterns.

## Testing

- Vitest config is `vitest.config.ts` at the repo root: node environment, globals, v8 coverage, tests matched under `apps/**` and `packages/**`.
- A test that needs a DOM opens with `// @vitest-environment jsdom`. Leave it off everything else, since jsdom costs about 2s per file.
- A test that spawns a process or waits on a real timer sets its own timeout. Do not raise the global 5s default.
- Setup is `apps/extension/src/test/setup.ts` (polyfills `Blob.arrayBuffer`, installs a mock `globalThis.browser`). Helpers: `resetBrowserMocks()`, `setMockMessageHandler(type, handler)`, `getDownloadCalls()`.
- Background tests dynamically import `background.ts` to capture the registered listener.
- Use `instagram`, Instagram's own public account, wherever a test, fixture, or doc needs a username. Keep real people's handles out of the repo.

## IG Schema Fixtures & Strict-Schema Posture

All Instagram API responses are decoded through Effect `Schema` tagged unions, not ad-hoc casts. The posture is **strict + loud**: decode failures surface as `ResponseShapeUnknown` with a user-actionable message. Unknown `__typename` values pass through silently so partial changes do not brick the whole response.

Sanitized fixtures live in `apps/extension/src/effect/__fixtures__/` (see the README there) and are decoded by `schemas.fixtures.test.ts`. Handwritten tests in `schemas.test.ts` cover edge cases only: missing required fields, null variants, Unknown passthrough, union dispatch.

Before debugging any Instagram failure (`IG_RATE_LIMITED`, `ResponseShapeUnknown`, a 403), read _Known server behavior_ in `docs/instagram-protocol.md`. Its _Reference sources_ name where to find request values instagram.com never sends.

When `ResponseShapeUnknown` fires in the wild:

1. If the request itself stopped working (App ID, ASBD ID, GraphQL doc ID, endpoint, transport), follow `docs/instagram-protocol.md` first. A changed endpoint, transport, or body also changes the fixture capture script and recaptures fixtures; that doc's fixture section says how.
2. `vp run generate:ig-fixtures`, then paste `.local/capture-ig-fixtures.mjs` into DevTools on a logged-in `instagram.com`.
3. Download raw JSON into `.local/raw-fixtures/`, review `vp run sanitize:ig-fixtures`, then install with `vp run sanitize:ig-fixtures -- --write`. The sanitizer is the privacy boundary for committed captures.
4. `vp test run`. Failing fixture tests show exactly what changed.
5. Update `apps/extension/src/effect/schemas.ts`, re-run tests, ship sanitized fixtures only.

## Domain language

Ubiquitous language lives in `CONTEXT.md`. Use its terms (Status, Visible Status, Instant, Highlight, Avatar) and honor its _Avoid_ list. Ambiguous decisions are recorded in `docs/adr/`.

## Documentation

Write processes and procedures as docs in `docs/`. AGENTS.md holds only what steers agents, plus pointers to those docs.

## Operation errors

The canonical failure registry and compatibility contract live in `docs/error-model.md`. When adding a failure code, update its producer, schema, normalizer, exhaustive presentation/recovery policy, diagnostics policy, documentation row, and focused tests together. Render diagnostic causes only through the diagnostics surface, never as ordinary UI copy.

## Pre-commit

Vite+ controls the pre-commit hook.

## Before opening a PR

Complete both gates before filing a PR:

- **Adversarial code review.** Run the user's `code-review` skill when available; otherwise run an adversarial review directly against the diff and repo standards. Fix confirmed findings and iterate for up to 3 review rounds until a pass comes back clean; if findings remain after round 3, note them in the PR description.
- **End-to-end verification.** For behavior changes, load `.agents/skills/verify-gramgrab/SKILL.md` and verify the changed flows end to end against the real extension and CLI before submitting.

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Validation

Run `vp install` after pulling remote changes. After any change, run:

```sh
vp run check
vp test run --changed origin/main
vp run fallow
```

`vp run check` checks formatting, lints with type-aware rules, and type checks the whole project with tsrs, each step on about 4 cores. Use it instead of `vp check`, which takes every core. Vitest is capped at 4 workers too.

Run only the tests relevant to the change. `--changed origin/main` runs the test files that import anything changed since `origin/main`, committed or not. It runs the full suite when the change touches a file in `forceRerunTriggers` in `vitest.config.ts`, such as `package.json`, test setup, or `__fixtures__/`. A test that reads a file from disk or spawns one cannot be traced through imports, so add that file there. When you know which test files cover the change, pass their paths to `vp test run` instead.

Clear `vp run fallow` findings by refactoring the code. Suppression comments, threshold or config changes, and baselines need the user's approval first. After a build or manifest change, also run `vp run verify:whatsapp-packages` against the built output.

Check `package.json` and `vite.config.ts` for scripts or tasks a change touches, and run them with `vp run <name>`. If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.
