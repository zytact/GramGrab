# Contributing to GramGrab

Thanks for taking the time to contribute. Read this page before opening a pull request so your changes fit the project's constraints and release pipeline.

## Before you write code

- **Bug fixes and open issues.** You can go straight to a pull request for a clear bug fix or an existing open issue.
- **New features and refactors.** Open an issue first to agree on scope before writing code. Unsolicited refactors and unscheduled features are likely to be closed.

## AI-assisted pull requests

AI-assisted pull requests are welcome only when a human takes full responsibility for them. Before opening one, review the entire diff yourself, run every local check, run an adversarial code review and end-to-end verification, and be ready to explain and verify the behavior. Unreviewed drive-by refactors will be closed.

## Hard invariants

Check the authoritative docs before changing these areas:

- **WhatsApp acquisition and privacy.** [docs/whatsapp-privacy.md](docs/whatsapp-privacy.md) is binding. The manifest declares no content scripts and no WhatsApp host permission, and WhatsApp history entries are receipts with no contact names or redownload buttons.
- **Operation errors.** [docs/error-model.md](docs/error-model.md) holds the canonical symbolic failure code registry and recovery policy.
- **Instagram protocol and schemas.** [docs/instagram-protocol.md](docs/instagram-protocol.md) covers protocol metadata, strict Effect schemas, and sanitized fixtures. Use only the public `instagram` handle in tests, fixtures, and docs. Keep real people's handles out of the repository.
- **Domain terminology.** Follow the terms and avoid list in [CONTEXT.md](CONTEXT.md).

Never edit `.repos/`, `CHANGELOG.md`, or the version in `package.json` by hand.

## Local checks, review, and verification

GramGrab uses Vite+ (`vp`) as its primary workflow CLI. Install dependencies with `vp install`, then run these checks before opening a pull request:

```bash
vp check
vp test run
vp run fallow
vp run build
```

If you changed the manifest or build setup, also run:

```bash
vp run verify:whatsapp-packages
```

Before opening a pull request, run an adversarial code review against your diff and verify behavior changes end to end. See [.agents/skills/verify-gramgrab/SKILL.md](.agents/skills/verify-gramgrab/SKILL.md) for the real-browser and CLI verification harness.

## Pull request titles and releases

Pull request titles must follow [Conventional Commits](https://www.conventionalcommits.org/) (`fix:`, `feat:`, `refactor:`, `docs:`, `chore:`). [release-please](https://github.com/googleapis/release-please) reads merged titles to bump the version, generate `CHANGELOG.md`, and publish signed releases. See [docs/releasing.md](docs/releasing.md) for details.

## Dependency policy

The committed `pnpm-lock.yaml` is authoritative for reproducible installs. CI uses `vp install --frozen-lockfile` and fails when dependency declarations and the lockfile drift.

Vite+, its Vite core alias, and its Vitest alias are a coordinated pre-1.0 toolchain. Their exact versions in `package.json` and the overrides must be updated together. Dependabot checks npm dependencies weekly and groups these three packages in a single pull request. Dependency updates are never merged automatically. Validate each update with `vp check`, `vp test run`, both production builds, and `vp run fallow` before merging.
