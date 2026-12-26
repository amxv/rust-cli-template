# Rust CLI Template

Start a Rust command-line tool with everything around it already working: tests, releases for macOS, Linux and Windows, an installer, a docs website and, if you want one, a Mac menu bar app. You write the tool.

## Two ways to ship

Pick one when you set up the project. You can't switch later.

| | Direct | npm |
| --- | --- | --- |
| Users install with | `curl -fsSL https://your-site/install.sh \| sh` | `npm install -g @you/tool` |
| Users update with | `tool upgrade`, or automatically every day | npm |
| Can include a Mac menu bar app | Yes | No |
| You need | A website for the installer (included) | An npm token |

If you don't choose, you get npm.

## Start a project

The examples create a tool called `pluck`.

**You need** Rust (through `rustup`), [`just`](https://just.systems), Python 3.11 or newer, Node.js, [Bun](https://bun.sh) for the website, and the GitHub CLI (`gh`). Direct distribution also needs the [`dist`](https://github.com/axodotdev/cargo-dist) version named in `dist-workspace.toml`.

### 1. Create the repository

```bash
gh repo create acme/pluck --public --template amxv/rust-cli-template --clone
cd pluck
```

### 2. Name it

This puts your tool's name, repository and website address everywhere they belong. For direct distribution:

```bash
just bootstrap \
  --cli-name pluck \
  --distribution direct \
  --canonical-url https://pluck.example.com \
  --description "A fast file picker"
```

For npm:

```bash
just bootstrap \
  --cli-name pluck \
  --distribution npm \
  --npm-package @acme/pluck \
  --description "A fast file picker"
```

The GitHub owner and repository come from your clone. The license is Apache-2.0 unless you pass `--license`. Run `just bootstrap --help` for every option.

It doesn't write any text for you. Replace this README, the landing page and the docs pages with your own.

### 3. Build your tool

The template has one small example command, `hello`. Replace it with yours.

```bash
just run hello        # build and try it
just check-fast       # quick check while you work
just check            # format, lints and tests; run this before you commit
```

| Where | What goes there |
| --- | --- |
| `src/cli.rs` | The commands and options users see |
| `src/commands/` | What each command does |
| `tests/` | Tests that run the finished tool |
| `docs/` | The website |

Projects follow the latest stable Rust.

### 4. Put the website online

```bash
just docs-install     # once
just docs-dev         # preview it locally
just docs-check       # check it before you commit
```

The site runs on Vercel. Create a Vercel project with **Root Directory** set to `docs`, then connect it once:

```bash
cd docs && vercel link --yes && cd ..
just vercel-provision
```

From then on, every push to `main` that changes `docs/` updates the site. Other pushes don't use up Vercel deployments. Leave Vercel's own Git deployments off, as they are in `docs/vercel.json`.

### 5. Prepare the first release

- **npm:** save your npm token with `gh secret set NPM_TOKEN`.
- **Direct:** the website must be online at the address you gave in step 2. Installs and updates get their installer from there.
- **Mac menu bar app:** create its signing certificate, as described [below](#mac-menu-bar-app).

### 6. Remove the setup files

When the name, website and signing are settled:

```bash
just bootstrap-clean
just check
```

This deletes the one-time setup scripts. Your code, website and release setup stay.

## Release

1. Set the new version in `Cargo.toml` and run `cargo check`, which updates `Cargo.lock`. Write what changed in `docs/src/content/docs/changelog.md`.
2. Run `just check` and `just docs-check`.
3. Commit and push to `main`.
4. Tag it:

```bash
just release-tag 0.2.0
```

GitHub Actions builds the tool for every platform and publishes it: macOS (Apple silicon and Intel), Linux (ARM and x64) and Windows (x64). The [release guide](.agents/skills/release/SKILL.md) has the full checklist.

To change what gets built, edit `dist-workspace.toml` and run `dist generate`. Don't edit `release.yml` by hand.

Publishing to crates.io is off. Pass `--crates-io` in step 2 to allow it, and publish there yourself with `cargo publish`.

## Updates (direct distribution)

Windows users install with the PowerShell script at `https://your-site/install.ps1`. Everyone gets these commands:

```bash
pluck upgrade --check      # is there a new version?
pluck upgrade              # install it
pluck auto-update on       # check every day and install new versions
pluck auto-update off
pluck auto-update status
```

Automatic updates are off until the user turns them on. They run even when the tool isn't open, and a failed check is tried again the next day. Every download is checked before it replaces anything.

## Mac menu bar app

Add `--macos-menubar` in step 2, together with `--distribution direct`. You get a small native app in `apps/menubar/` with a menu for updates, opening at login and the docs.

**Where it goes.** The app installs to `~/Applications` with your tool inside it. The `pluck` command links to that copy, so the two always update together. Linux and Windows users get just the command.

**Sign it once, before the first release:**

```bash
just signing-provision
```

macOS remembers permissions, such as microphone access, by the app's signature. This creates a certificate that stays the same for every release, so users aren't asked again after each update. Commit the two files it names and push, so the website has the new installer.

The private key is saved as a GitHub secret and in your Mac's Keychain, as `<owner>/<repo> release signing key`. **Never lose or replace it.** Installed apps would refuse your updates, and users would have to allow every permission again.

**Try it locally** with `just menubar-build`. These builds aren't signed with your certificate, so don't share them.

**Release it** the same way as above. If GitHub has no Mac available, publish the Mac version from your own:

```bash
just release-mac 0.2.0
```

The other platforms never wait for the Mac build. Mac users stay on their current version until it's out.

**Not notarized.** The certificate is your own, not Apple's. Installing with the `curl` command normally opens without a warning, but macOS may block an app downloaded in a browser.

## Working on this project

[AGENTS.md](AGENTS.md) explains the code, the rules to keep and the reasons behind them. [CONTRIBUTORS.md](CONTRIBUTORS.md) covers contributing.

## License

Apache-2.0
