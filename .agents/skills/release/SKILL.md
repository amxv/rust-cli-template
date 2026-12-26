---
name: release
description: Use this skill when the user says to cut, ship, publish, or create a new release for this Rust CLI.
allowed-tools: Bash, Read, Write, Edit
---

# Release this Rust CLI

Use this skill whenever the user asks for a new release.

`Cargo.toml` owns the package version. `docs/src/content/docs/changelog.md` owns curated release notes. `dist` owns release artifacts, GitHub Release creation, attestations, and the one configured installation/publishing method: npm **or** direct shell/PowerShell installers.

## 1. Inspect release state

Start from the repository root and read:

```text
Cargo.toml
dist-workspace.toml
docs/src/content/docs/changelog.md
```

Inspect Git/release state:

```bash
git status --short --branch
git fetch origin --tags
git tag --sort=-version:refname | head -n 10
gh release list --limit 10
git log --oneline --decorate -n 30
```

Identify the most recent release tag and review the commits/diff since it. Understand any uncommitted changes before editing release metadata.

Normally release from `main` with the branch pushed and synchronized with `origin/main` before the final tag is created.

## 2. Choose the version

If the user supplied an exact version, use it.

Otherwise choose the smallest SemVer bump justified by user-visible changes since the previous release:

- breaking compatibility change: major bump
- new backward-compatible functionality: minor bump
- fixes, performance improvements, or maintenance: patch bump
- before `1.0.0`, use a minor bump for breaking changes and a patch bump for compatible fixes

Do not reuse an existing tag, GitHub Release version, or npm version (when npm is enabled).

Update `package.version` in `Cargo.toml`, then run Cargo once without `--locked` so the root package entry in `Cargo.lock` follows the new version. Confirm the resolved package version:

```bash
cargo metadata --no-deps --format-version 1 \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["packages"][0]["version"])'
```

The value must exactly match the version about to be tagged.

## 3. Write the changelog

Update `docs/src/content/docs/changelog.md` manually using the actual changes since the previous release.

The new entry should:

- be first in the changelog
- use the exact version and current release date
- explain user-visible behavior, fixes, performance changes, compatibility changes, and installation changes
- combine related commits into concise release notes
- omit internal refactors and docs-only styling/navigation work unless they materially affect users
- avoid copying raw commit subjects verbatim

For a maintenance-only release with no direct user-visible behavior change, say so plainly rather than inventing features.

## 4. Verify release configuration

Read the pinned `cargo-dist` version from `dist-workspace.toml` and use that exact version.

If `dist-workspace.toml` changed since the previous committed release configuration, regenerate the release workflow before validation:

```bash
dist generate
```

The generated `.github/workflows/release.yml` should match the committed dist configuration.

When npm publishing is configured, `publish-jobs` is `["./publish-npm"]` and `.github/workflows/publish-npm.yml` publishes the package with `scripts/npm-apple-silicon.mjs`. Both files must be committed. Confirm the GitHub secret exists without reading its value:

```bash
gh secret list --json name --jq 'any(.[]; .name == "NPM_TOKEN")'
```

A missing required publishing secret is a release blocker; configure it through the user's established secure credential path before tagging.

## 5. Validate

Run from the repository root. The Astro check validates documentation changes;
the deployment platform owns its production build:

```bash
just check
just docs-check
dist plan
git diff --check
```

`dist plan` must describe the expected platform archives, checksums, and release manifest. For `installers = ["npm"]`, expect an npm package and **no shell/PowerShell installer**. The `custom-publish-npm` job in `release.yml` publishes it. For `installers = ["shell", "powershell"]`, expect those installers and **no npm package or publish job**.

If crates.io publishing is enabled in `Cargo.toml` and this release is intended for crates.io too, also run:

```bash
cargo publish --dry-run
```

Treat crates.io publication as a separate publication channel with its own authentication/trusted-publisher state.

## Optional Swift macOS menu bar release

Projects with `apps/menubar` publish their Mac app from `.github/workflows/release-macos.yml`, which waits for
the GitHub Release. A Linux job cross-compiles the CLI for Apple silicon, and a Mac job passes it to
`scripts/release-mac.sh`, which builds the Swift app, signs and publishes. Before every release, check that
`apps/menubar/signing/release.pem` is committed and that `docs/public/install.sh` has a `certificate` value.

**If either is missing, stop and tell the user: something is wrong.** The project got its certificate when it was
set up. Never create another one, because everyone who has the app would stop getting updates. "Signing" in
`GUIDE.md` says how to restore it.

**If no Mac runner has started about 10 minutes after the release appeared**, tell the user and offer to publish
from their Mac. When they agree, run this on the Mac that has the signing key, with the CLI from the same run:

```bash
run="$(gh run list --workflow release-macos.yml --branch v${VERSION} --limit 1 --json databaseId --jq '.[0].databaseId')"
gh run download "$run" --name macos-cli --dir "${TMPDIR:-/tmp}/macos-cli-${VERSION}"
just release-mac ${VERSION} --cli "${TMPDIR:-/tmp}/macos-cli-${VERSION}"/*
```

It builds the pushed tag, signs it with the same key, tests the installer, stops the waiting run and publishes.
Never build a Mac download by hand, replace a published one, or create a new certificate.

Afterwards the release must have `<cli>_darwin_arm64.tar.gz` and its `.sha256`.
Without `apps/menubar`, expect none of this.

## 6. Commit and push release preparation

Review the diff. Release preparation normally includes:

- `Cargo.toml`
- `Cargo.lock`
- `docs/src/content/docs/changelog.md`
- `dist-workspace.toml` and generated release workflow only when distribution configuration intentionally changed

Commit and push those changes to the release branch before tagging.

Confirm the pushed commit is the commit intended for release.

## 7. Tag the Cargo version

Create the tag through the repository helper:

```bash
just release-tag ${VERSION}
```

The helper verifies that `${VERSION}` matches Cargo metadata before pushing `v${VERSION}`.

Do not create an alternate tag merely to recover from a failed workflow. Fix the actual failure and retry the same release workflow/tag when possible.

## 8. Watch the release workflow

Find the run created by the pushed tag:

```bash
gh run list --workflow release.yml --limit 5
```

Watch the specific run through completion:

```bash
gh run watch <run-id> --exit-status
```

If it fails, inspect the failed job and fix the underlying issue before declaring the release complete.

## 9. Verify published outputs

Verify the GitHub Release and its assets:

```bash
gh release view "v${VERSION}" --json tagName,name,url,assets
```

**Only when npm publishing is configured**, verify npm publication using the package identity from `dist-workspace.toml`:

```bash
npm view "<npm-package>" version dist-tags.latest --json
```

For direct distribution, instead verify that the website-hosted `/install.sh` and `/install.ps1` match the GitHub Release installer artifact names, and test the installer plus `upgrade --check` and `auto-update on|off|status` using an isolated/mock scheduler. Confirm the GitHub Release contains only the artifacts described by `dist plan`.

If crates.io publication was requested, publish/verify it separately and report its status separately from GitHub/npm.

## 10. Report completion

Report:

- released version and tag
- release commit
- changelog summary
- validation results
- GitHub Actions release result
- GitHub Release URL and artifact set
- npm package/version **or** direct install/upgrade verification
- crates.io status when applicable
- any non-blocking warnings
