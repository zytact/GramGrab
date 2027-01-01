# Contributing to GramGrab

## Before you write code

- **Bug fixes and open issues.** Go straight to a pull request for a clear bug fix or an existing open issue.
- **New features and unsolicited refactors.** Open an issue first to agree on scope before writing code.

## AI-assisted pull requests

AI-assisted pull requests are welcome only when a human takes full responsibility for them. Before opening one, review the entire diff yourself, run every local check, run an adversarial code review and end-to-end verification, and be ready to explain and verify the behavior. Maintainers close unreviewed drive-by refactors.

## Hard invariants

Check these docs before changing related areas:

- **WhatsApp acquisition and privacy.** [docs/whatsapp-privacy.md](docs/whatsapp-privacy.md) is binding: no WhatsApp host permission and receipt-only history with no contact names or re-download affordances. [verify-whatsapp-package.mjs](apps/extension/scripts/verify-whatsapp-package.mjs) enforces no content scripts and no WhatsApp host permission against built manifests.
- **Operation errors.** [docs/error-model.md](docs/error-model.md) holds the canonical symbolic failure code registry and recovery policy.
- **Instagram protocol and schemas.** [docs/instagram-protocol.md](docs/instagram-protocol.md) covers protocol metadata, strict Effect schemas, and sanitized fixtures. Use only the public `instagram` handle in tests, fixtures, and docs. Keep real people's handles out of the repository.
- **Domain terminology.** Follow the terms and avoid list in [CONTEXT.md](CONTEXT.md).

Never edit `.repos/`, `CHANGELOG.md`, or the version in `package.json` by hand.

## Local checks, review, and verification

GramGrab uses Vite+ through the `vp` CLI. Install dependencies with `vp install`, then run these checks before opening a pull request. `vp run check` runs the format check and type-aware lint on 4 threads, then a whole-program `tsrs --noEmit` type check. CI runs it too:

```bash
vp run check
vp test run
vp run fallow
vp run build
```

Fetch `origin/main` first so `vp run fallow` diffs against current `main`. If you changed the manifest or build setup, also run:

```bash
vp run verify:whatsapp-packages
```

Before opening a pull request, run an adversarial code review against your diff and verify behavior changes end to end. See [.agents/skills/verify-gramgrab/SKILL.md](.agents/skills/verify-gramgrab/SKILL.md) for the real-browser and CLI verification harness.

## Pull request titles and releases

Pull request titles must follow [Conventional Commits](https://www.conventionalcommits.org/), such as `fix:`, `feat:`, `refactor:`, `docs:`, or `chore:`. [release-please](https://github.com/googleapis/release-please) reads merged titles to bump the version, write `CHANGELOG.md`, and create the GitHub release, which triggers the release workflow to build and sign assets. See [docs/releasing.md](docs/releasing.md) for details.

## Extension icon

`apps/extension/icons/icon.svg` is the source. After editing it, regenerate the PNGs with ImageMagick and commit them together:

```bash
cd apps/extension/icons
for size in 16 48 96 128; do
  magick -background none -density 1152 icon.svg -filter Box -resize "${size}x${size}" -strip "PNG32:icon-${size}.png"
done
```

## Dependency policy

The committed `pnpm-lock.yaml` is authoritative for reproducible installs. CI uses `vp install --frozen-lockfile` and fails when dependency declarations and the lockfile drift.

Vite+, its Vite core alias, and tsrs move together. Their exact versions live in the `catalog` in `pnpm-workspace.yaml`, and Vitest comes from Vite+. Upgrade them with `pnpm dlx --package=vite-plus@<version> vp migrate --no-interactive`, then set `tsrs` to the version Vite+ depends on (`npm view vite-plus@<version> dependencies.tsrs`) so lint and the type check run one checker. Dependabot checks npm dependencies weekly and groups these packages in a single pull request. Maintainers do not merge dependency updates automatically. Validate each update with the local checks above before merging.
