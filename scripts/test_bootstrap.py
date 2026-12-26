#!/usr/bin/env python3
"""Run isolated bootstrap regressions without modifying the template checkout."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NPM_JOB = (".github/workflows/publish-npm.yml", "scripts/npm-apple-silicon.mjs")
PROSE_FILES = (
    "README.md", "GUIDE.md", "AGENTS.md",
    "docs/src/pages/index.astro", "docs/src/pages/docs/index.astro",
    "docs/src/content/docs/install.md", "docs/src/content/docs/changelog.md",
)


def copy_repo(destination: Path) -> Path:
    shutil.copytree(
        ROOT, destination,
        ignore=shutil.ignore_patterns(".git", "target", "node_modules", ".astro", ".vercel", "dist", "__pycache__", ".DS_Store"),
    )
    return destination


def run(repo: Path, *command: str) -> str:
    env = dict(os.environ, LICENSE_AUTHOR="Template test", LICENSE_YEAR="2026")
    p = subprocess.run(command, cwd=repo, text=True, capture_output=True, env=env, check=False)
    if p.returncode:
        raise AssertionError(f"{' '.join(command)} failed ({p.returncode}):\n{p.stdout}\n{p.stderr}")
    return p.stdout


def toml(repo: Path, filename: str) -> dict:
    with (repo / filename).open("rb") as f:
        return tomllib.load(f)


def project_files(repo: Path) -> set[str]:
    skipped = {".git", "target", "node_modules", "__pycache__"}
    paths = (path.relative_to(repo) for path in repo.rglob("*") if path.is_file())
    return {path.as_posix() for path in paths if not skipped & set(path.parts)}


def recipes(repo: Path) -> set[str]:
    return set(re.findall(r"(?m)^([a-z][a-z-]*)(?: [^:\n]*)?:(?!=)", (repo / "Justfile").read_text()))


def leftovers(repo: Path, files: set[str], removed_recipes: set[str]) -> list[str]:
    """Lines that name a file or recipe that is gone. `files` are the project's files before cleanup."""
    kept = project_files(repo)
    kept_names = {Path(path).name for path in kept}
    names = files - kept
    # "scripts" alone is an ordinary word, so only folders inside another one count.
    names |= {parent.as_posix() for path in names for parent in Path(path).parents
              if len(parent.parts) > 1 and not (repo / parent).exists()}
    # Text often names a script without its folder.
    names |= {Path(path).name for path in names if path.startswith("scripts/") and path.count("/") == 1 and "." in path} - kept_names
    patterns = [rf"(?<![\w-]){re.escape(name)}(?![\w-])" for name in names]
    patterns += [rf"(?<![\w-]){name}(?![\w-])" if "-" in name else rf"\bjust {name}(?![\w-])" for name in removed_recipes]
    pattern = re.compile("|".join(patterns))
    found = []
    for path in sorted(kept - {"README.md"}):  # Projects write their own README.
        for number, line in enumerate((repo / path).read_text(errors="replace").splitlines(), 1):
            if pattern.search(line):
                found.append(f"{path}:{number}: {line.strip()}")
    return found


class BootstrapTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="rust-cli-scaffold-")
        self.addCleanup(self.temp.cleanup)
        self.repo = copy_repo(Path(self.temp.name) / "checkout")
        self.prose = {p: (self.repo / p).read_bytes() for p in PROSE_FILES}

    def bootstrap(self, distribution: str, menubar: bool = False) -> None:
        args = [
            "python3", "scripts/bootstrap.py", "--cli-name", "spark", "--crate-name", "spark",
            "--github-owner", "example", "--github-repo", "spark", "--description", 'A "fast" native CLI',
            "--homepage", "https://spark.example.com", "--canonical-url", "https://spark.example.com",
            "--distribution", distribution,
        ]
        if menubar:
            args.append("--macos-menubar")
        run(self.repo, *args)
        for relative, original in self.prose.items():
            self.assertEqual((self.repo / relative).read_bytes(), original, f"bootstrap modified {relative}")
        self.assertEqual(toml(self.repo, "Cargo.toml")["package"]["name"], "spark")
        self.assertEqual(toml(self.repo, "Cargo.toml")["package"]["repository"], "https://github.com/example/spark")
        self.assertEqual(toml(self.repo, "Cargo.toml")["package"]["description"], 'A "fast" native CLI')
        self.assertIn('"name": "spark"', (self.repo / "docs/src/data/docs.ts").read_text())
        self.assertIn('"repoUrl": "https://github.com/example/spark"', (self.repo / "docs/src/data/docs.ts").read_text())
        self.assertIn("https://spark.example.com", (self.repo / "docs/astro.config.mjs").read_text())
        self.assertIn("npm install -g @example/spark" if distribution == "npm"
                      else "curl -fsSL https://spark.example.com/install.sh | sh",
                      (self.repo / "docs/src/data/docs.ts").read_text())
        license_text = (self.repo / "LICENSE").read_text()
        self.assertIn("Copyright 2026 Template test\n", license_text)
        self.assertNotIn("amxv", license_text, "a new project must not name the template's author")
        self.assertIn("@example/spark-docs", (self.repo / "docs/package.json").read_text())
        vercel = json.loads((self.repo / "docs/vercel.json").read_text())
        self.assertIs(vercel["git"]["deploymentEnabled"], False)
        self.assertNotIn("ignoreCommand", vercel)
        workflow = (self.repo / ".github/workflows/docs.yml").read_text()
        self.assertIn('"docs/**"', workflow)
        self.assertIn("VERCEL_TOKEN", workflow)
        self.assertIn("working-directory: .", workflow)
        self.assertIn("cp -R docs/.vercel/output .vercel/output", workflow)
        ci = (self.repo / ".github/workflows/ci.yml").read_text()
        self.assertIn("toolchain: stable", ci)
        self.assertEqual(toml(self.repo, "rust-toolchain.toml")["toolchain"]["channel"], "stable")
        self.assertNotIn("rust-version", (self.repo / "Cargo.toml").read_text())

    def cleanup(self) -> None:
        files, all_recipes = project_files(self.repo), recipes(self.repo)
        run(self.repo, "just", "bootstrap-clean")
        removed_recipes = all_recipes - recipes(self.repo)
        self.assertIn("vercel-provision", removed_recipes)
        self.assertEqual(leftovers(self.repo, files, removed_recipes), [], "these lines name something cleanup removed")
        self.assertFalse((self.repo / "scripts/provision-vercel.mjs").exists())
        self.assertTrue((self.repo / ".github/workflows/docs.yml").exists(),
                        "Bootstrap cleanup must retain docs-only production deployment workflow")
        self.assertTrue((self.repo / "docs/scripts/should-build.mjs").exists(),
                        "Bootstrap cleanup must retain Vercel docs-only filtering")
        self.assertFalse((self.repo / "scripts/bootstrap.py").exists())
        self.assertFalse((self.repo / "scripts/cleanup.py").exists())
        self.assertFalse((self.repo / "scripts/direct-templates").exists())
        self.assertFalse((self.repo / "scripts/licenses").exists())
        self.assertNotIn("bootstrap *args:", (self.repo / "Justfile").read_text())
        self.assertNotIn("bootstrap-clean:", (self.repo / "Justfile").read_text())
        self.assertNotIn("vercel-provision:", (self.repo / "Justfile").read_text())
        self.assertFalse((self.repo / ".github/workflows/template.yml").exists())

    def test_just_bootstrap_preserves_quoted_arguments(self) -> None:
        run(self.repo, "just", "bootstrap", "--cli-name", "spark",
            "--github-owner", "example", "--github-repo", "spark",
            "--description", 'A "fast" native CLI with spaces',
            "--distribution", "npm")
        self.assertEqual(toml(self.repo, "Cargo.toml")["package"]["description"],
                         'A "fast" native CLI with spaces')
        self.cleanup()
        self.assertIn('set positional-arguments\n', (self.repo / "Justfile").read_text())
        self.assertIn("Hello, two words!", run(self.repo, "just", "run", "hello", "two words"))

    def test_npm_only(self) -> None:
        self.bootstrap("npm")
        run(self.repo, "node", "--test", "scripts/provision-vercel.test.mjs")
        self.assertFalse((self.repo / "apps/menubar").exists())
        dist = toml(self.repo, "dist-workspace.toml")["dist"]
        self.assertEqual(dist["installers"], ["npm"])
        self.assertEqual(dist["publish-jobs"], ["./publish-npm"])
        self.assertEqual(dist["npm-package"], "spark")
        self.assertEqual(dist["npm-scope"], "@example")
        self.assertFalse((self.repo / "docs/public/install.sh").exists())
        self.assertFalse((self.repo / "src/commands/upgrade.rs").exists())
        self.assertIn("uses: ./.github/workflows/publish-npm.yml",
                      (self.repo / ".github/workflows/release.yml").read_text())
        run(self.repo, "dist", "generate", "--check")
        run(self.repo, "node", "--test", "scripts/npm-apple-silicon.test.mjs")
        for relative in NPM_JOB:
            for name in ("amxv", "rust-cli-template", "mycli"):
                self.assertNotIn(name, (self.repo / relative).read_text(), f"{relative} names the template")
        run(self.repo, "cargo", "test", "--locked")
        self.cleanup()
        for relative in NPM_JOB:
            self.assertTrue((self.repo / relative).exists(), f"npm releases need {relative}")
        self.assertFalse((self.repo / "scripts/npm-apple-silicon.test.mjs").exists())
        self.assertFalse((self.repo / "scripts/direct-templates/menubar").exists())
        run(self.repo, "cargo", "check", "--locked")

    def test_direct_only(self) -> None:
        self.bootstrap("direct")
        self.assertFalse((self.repo / "apps/menubar").exists())
        self.assertFalse((self.repo / ".github/workflows/release-macos.yml").exists())
        dist = toml(self.repo, "dist-workspace.toml")["dist"]
        self.assertEqual(dist["installers"], ["shell", "powershell"])
        self.assertEqual(dist["publish-jobs"], [])
        self.assertNotIn("npm-scope", dist)
        self.assertNotIn("npm-package", dist)
        self.assertNotIn("github-custom-job-permissions", dist)
        self.assertNotIn("publish-npm", (self.repo / ".github/workflows/release.yml").read_text())
        for relative in (*NPM_JOB, "scripts/npm-apple-silicon.test.mjs"):
            self.assertFalse((self.repo / relative).exists(), f"direct projects can't use {relative}")
        run(self.repo, "dist", "generate", "--check")
        installer = (self.repo / "docs/public/install.sh").read_text()
        self.assertIn("${cli}-installer.sh", installer)
        self.assertIn("cli='spark'", installer)
        self.assertIn("github.com/example/spark", installer)
        self.assertIn("${Cli}-installer.ps1", (self.repo / "docs/public/install.ps1").read_text())
        self.assertIn("https://spark.example.com", (self.repo / "src/commands/upgrade.rs").read_text())
        self.assertTrue((self.repo / "src/commands/auto_update.rs").exists())
        self.assertIn("AutoUpdate", (self.repo / "src/cli.rs").read_text())
        run(self.repo, "sh", "-n", "docs/public/install.sh")
        run(self.repo, "cargo", "fmt", "--all", "--", "--check")
        run(self.repo, "cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings")
        run(self.repo, "cargo", "test", "--locked")
        output = run(self.repo, "cargo", "run", "--quiet", "--", "upgrade", "--help")
        self.assertIn("--check", output)
        self.check_auto_update_controls()
        self.cleanup()
        self.assertFalse((self.repo / "scripts/direct-templates/menubar").exists())
        self.assertTrue((self.repo / "docs/public/install.sh").exists())
        self.assertTrue((self.repo / "src/commands/upgrade.rs").exists())
        self.assertTrue((self.repo / "src/commands/auto_update.rs").exists())
        run(self.repo, "cargo", "check", "--locked")

    def test_menu_bar_requires_direct_distribution(self) -> None:
        p = subprocess.run(
            ["python3", "scripts/bootstrap.py", "--macos-menubar", "--distribution", "npm"],
            cwd=self.repo, text=True, capture_output=True
        )
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("--macos-menubar requires --distribution direct", p.stderr)
        self.assertFalse((self.repo / "apps/menubar").exists())

    def test_direct_menu_bar_project_is_consistent(self) -> None:
        # scripts/mac-release.test.mjs covers building, signing, releasing and upgrading the app.
        self.bootstrap("direct", menubar=True)
        dist = toml(self.repo, "dist-workspace.toml")["dist"]
        self.assertFalse([target for target in dist["targets"] if "apple" in target])
        self.assertEqual(dist["installers"], ["shell", "powershell"])
        release = (self.repo / ".github/workflows/release.yml").read_text()
        self.assertNotIn("publish-npm", release)
        for relative in NPM_JOB:
            self.assertFalse((self.repo / relative).exists(), f"direct projects can't use {relative}")
        self.assertNotIn("menubar", release)
        # Rust is cross-compiled on Linux; the Mac job gets that CLI and needs no Rust.
        linux, mac = (self.repo / ".github/workflows/release-macos.yml").read_text().split("\n  publish:\n")
        self.assertIn("rust-toolchain@stable", linux)
        self.assertNotIn("rust-toolchain", mac)
        self.assertIn("runs-on: xcode-27", mac)
        cli = toml(self.repo, "Cargo.toml")["bin"][0]["name"]
        self.assertIn(f"apps/menubar/build-cli.sh cli/{cli}\n", linux)
        self.assertIn(f"--cli cli/{cli}\n", mac)
        run(self.repo, "dist", "generate", "--check")
        run(self.repo, "sh", "-n", "docs/public/install.sh")
        run(self.repo, "cargo", "fmt", "--all", "--", "--check")
        run(self.repo, "cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings")
        run(self.repo, "cargo", "test", "--locked")
        # Cleanup removes the only way to create the certificate, so it must exist by then.
        refused = subprocess.run(["just", "bootstrap-clean"], cwd=self.repo, text=True, capture_output=True)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("signing-provision", refused.stderr)
        self.assertTrue((self.repo / "scripts/provision-signing.mjs").exists())
        certificate = self.repo / "apps/menubar/signing/release.pem"
        certificate.parent.mkdir()
        certificate.write_text("stand-in\n")
        self.cleanup()
        self.assertNotIn("signing-provision", recipes(self.repo))
        self.assertTrue(certificate.exists())

    def check_auto_update_controls(self) -> None:
        run(self.repo, "cargo", "build", "--locked")
        cargo = json.loads(run(self.repo, "cargo", "metadata", "--no-deps", "--format-version", "1"))
        cli = Path(cargo["target_directory"]) / "debug" / ("spark.exe" if os.name == "nt" else "spark")
        self.assertTrue(cli.is_file(), f"missing compiled fixture executable: {cli}")
        home = self.repo / "scheduler-home"
        commands = self.repo / "scheduler-bin"
        home.mkdir()
        commands.mkdir()
        fake = commands / ("launchctl" if sys.platform == "darwin" else "systemctl")
        fake.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$SCHEDULER_TEST_LOG\"\n"
                        "if [ \"$1\" = print ]; then\n"
                        "  case \"$2\" in */com.example.spark.auto-update) exit 1 ;; esac\n"
                        "fi\nexit 0\n")
        fake.chmod(0o755)
        log = self.repo / "scheduler.log"
        env = {**os.environ, "HOME": str(home), "XDG_CONFIG_HOME": str(home / ".config"),
               "PATH": f"{commands}:{os.environ.get('PATH', '')}", "SCHEDULER_TEST_LOG": str(log)}
        fake_curl = commands / "curl"
        fake_curl.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CURL_TEST_LOG\"\n"
                             "if [ \"${FAKE_CURL_FAIL:-0}\" = 1 ]; then exit 7; fi\n"
                             "printf 'HTTP/2 302\\r\\nlocation: https://github.com/example/spark/releases/tag/v0.1.0\\r\\n\\r\\n'\n")
        fake_curl.chmod(0o755)
        curl_log = self.repo / "curl.log"
        env["CURL_TEST_LOG"] = str(curl_log)

        def invoke(*args: str) -> str:
            result = subprocess.run([str(cli), *args], text=True, capture_output=True, env=env, cwd=self.repo)
            self.assertEqual(result.returncode, 0, f"{' '.join(args)}: {result.stderr}")
            return result.stdout

        self.assertIn("off", invoke("auto-update", "status"))
        invoke("upgrade", "--automatic")  # disabled, no real network access
        invoke("auto-update", "on")
        self.assertIn("on (every 24 hours)", invoke("auto-update", "status"))
        env["FAKE_CURL_FAIL"] = "1"
        failed = subprocess.run([str(cli), "upgrade", "--automatic"], text=True, capture_output=True, cwd=self.repo, env=env)
        self.assertNotEqual(failed.returncode, 0, "network failure must be surfaced")
        self.assertIn("on", invoke("auto-update", "status"), "a failed check must not disable scheduling")
        first_calls = len(curl_log.read_text().splitlines())
        self.assertEqual(first_calls, 1)
        invoke("upgrade", "--automatic")  # already claimed today; no retry loop
        self.assertEqual(len(curl_log.read_text().splitlines()), 1)
        env.pop("FAKE_CURL_FAIL")
        checked = invoke("upgrade", "--check")
        self.assertIn("Installed: 0.1.0", checked)
        self.assertIn("Latest: 0.1.0", checked)
        self.assertNotIn("Update available.", checked)
        if sys.platform == "darwin":
            self.assertIn("bootstrap gui/", log.read_text())
            self.assertIn("86400", (home / "Library/LaunchAgents/com.example.spark.auto-update.plist").read_text())
        else:
            self.assertIn("enable --now", log.read_text())
            self.assertIn("OnCalendar=daily", (home / ".config/systemd/user/example.spark.auto-update.timer").read_text())
        invoke("auto-update", "off")
        self.assertIn("off", invoke("auto-update", "status"))
        invoke("upgrade", "--automatic")  # opt-out is persistent


if __name__ == "__main__":
    unittest.main(verbosity=2)
