# Working on the template

For changing the template itself. `just bootstrap-clean` deletes this file from new projects.

## What's here

| File | Job |
| --- | --- |
| `bootstrap.py` | `just bootstrap`: fill in the new project's identity and chosen distribution |
| `cleanup.py` | `just bootstrap-clean` |
| `licenses/` | The Apache-2.0 text |
| `provision-vercel.mjs` | `just vercel-provision` |
| `provision-signing.mjs` | `just signing-provision` |
| `npm-apple-silicon.mjs` | Used by `.github/workflows/publish-npm.yml`. npm projects keep both files, direct projects lose them |
| `direct-templates/` | Files that direct projects get: installers, update commands, the Mac app |

## Rules

- Setup never edits `README.md`, `GUIDE.md`, `AGENTS.md` or the docs pages. New projects write their own README and pages, and keep the guide.
- So `GUIDE.md` and `AGENTS.md` must be true for a finished project. Anything about setting one up belongs in `README.md`.
- The same goes for every other file that stays: none may name a script or recipe that `just bootstrap-clean` removes. The cleanup test fails when one does. Above all, a finished project must treat a missing signing certificate as a mistake to undo, never as a reason to create one.
- The installers pass cargo-dist `<CLI>_UNMANAGED_INSTALL`, never `<CLI>_INSTALL_DIR`. The second one means a Cargo home, so cargo-dist adds `bin/` to it and the command ends up in `bin/bin/`.
- A project gets only what it chose. npm projects have no installers or update commands, direct projects have no npm package, and without `--macos-menubar` there is no Swift code, Mac workflow or app installer.
- The setup scripts refuse to create tokens or keys for the template repositories.
- The Go and Rust templates share these files. Change them in both: `provision-vercel.mjs`, `provision-signing.mjs`, their tests, `mac-release.test.mjs`, and in `direct-templates/menubar/` everything except `build-cli.sh` and `release-macos.yml`.
- This repository checks its website but never deploys it.

## Tests

```bash
just check                                                # the starter tool
python3 -m unittest scripts/test_bootstrap.py             # setup and cleanup; needs dist
node --test scripts/*.test.mjs                            # everything else; needs dist
```

- `installers.test.mjs` installs and upgrades a real project and checks which file the command runs.
- `mac-release.test.mjs` builds, signs and upgrades real apps, with stand-ins for GitHub and the Keychain.
- The others cover tokens, signing and the npm installer.

`.github/workflows/template.yml` runs them on every push: setup and cleanup on Linux, the rest on Linux, macOS and Windows. New projects don't keep that workflow.
