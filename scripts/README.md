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
- A project gets only what it chose. npm projects have no installers or update commands, direct projects have no npm package, and without `--macos-menubar` there is no Swift code, Mac workflow or app installer.
- The setup scripts refuse to create tokens or keys for the template repositories.
- The Go and Rust templates share these files. Change them in both: `provision-vercel.mjs`, `provision-signing.mjs`, their tests, `mac-release.test.mjs`, and in `direct-templates/menubar/` everything except `build-cli.sh` and `release-macos.yml`.
- This repository checks its website but never deploys it.

## Tests

```bash
just check                                                # the starter tool
python3 -m unittest scripts/test_bootstrap.py             # setup and cleanup; needs dist
node --test scripts/*.test.mjs                            # tokens, signing, the npm installer and the Mac app release
```

The Mac release test builds real apps, but uses stand-ins for GitHub and the Keychain. None of the tests in this folder run in CI, so run them yourself.
