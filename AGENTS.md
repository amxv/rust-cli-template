# AGENTS.md

Rules for coding agents working in this project. [GUIDE.md](GUIDE.md) explains how everything works and why. Read its section on whatever you're about to change.

## Commands

```bash
just check-fast                # quick check while you work
just check                     # format, lints and tests; run before you commit
cargo test --locked <name>     # one test
just docs-check                # after changing the website
just docs-test                 # after changing its deployment
```

## Code

- Keep `src/main.rs` tiny. Behavior belongs in the library and in `src/commands/`, where tests can reach it.
- Use typed `clap` arguments and subcommands, never manual argument parsing.
- Keep each command's `--help` useful, with examples, as the tool grows.
- Unsafe code is forbidden, and `dbg!`, `todo!` and `unimplemented!` don't pass the lints.
- Use Rust 2024 idioms on the latest stable Rust. When a new release brings new warnings, fix them. Don't pin an older version.
- Keep `Cargo.lock` committed.
- When a command changes, update its docs page in the same change.

## Releases

- For any request to release, follow `.agents/skills/release/SKILL.md`.
- The project ships either directly or through npm. Never mix the two.
- `dist-workspace.toml` decides what is built. Never edit `.github/workflows/release.yml` by hand: run `dist generate` and commit both files.
- Mac builds are for Apple silicon only. Don't add Intel or universal builds.
- Never print, log or commit a token or key.

## Updates (direct distribution)

- Automatic updates stay off until the user turns them on. A failed check never changes that setting and never causes repeated retries.
- Tests use a temporary home folder and a stand-in for the system scheduler. Never register real jobs.

## Mac menu bar app (only if `apps/menubar` exists)

- `apps/menubar/build.sh` puts the CLI inside the app (`Contents/Helpers/`) and signs both.
- `apps/menubar/signing/release.pem` is the public release certificate and `docs/public/install.sh` accepts only that one. Never create a new certificate, change the bundle identifier or sign releases another way. macOS would treat the update as a different app, and users would lose their permissions. If the certificate or its key is missing, stop and tell the user.
- `scripts/release-mac.sh` is the only way Mac downloads are published, in GitHub Actions and on a Mac.
- Hardened runtime is off. Turning it on needs entitlements for the microphone and similar access.
- The app isn't notarized. Never disable Gatekeeper, strip quarantine marks or promise that a browser download opens without a warning.
- Tests never touch the real Keychain or GitHub, and never register login items.

## Website

- Keep everything for the website in `docs/`, including its dependencies.
- Shared layouts, behavior and styles come from the `zuedocs` package. Keep only this project's content and settings here, instead of copying those files.
- Leave the deployment settings listed in [GUIDE.md](GUIDE.md#settings-to-leave-alone) as they are. Several look wrong but aren't.
- `just docs-check` is enough locally. GitHub Actions makes the production build.
