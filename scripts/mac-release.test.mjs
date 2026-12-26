// Runs the whole life of a Mac app release against stand-ins for GitHub and the Keychain: bootstrap,
// signing setup, a release from CI, a release from a Mac, install, upgrade and refused downloads.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rust = fs.existsSync(path.join(root, 'Cargo.toml'));

// gh and security, reduced to what the scripts use. State lives in $FAKE_STATE.
const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const state = process.env.FAKE_STATE;
const args = process.argv.slice(2);
const file = (name) => path.join(state, name);
const log = (line) => fs.appendFileSync(file('log'), line + '\\n');
if (path.basename(process.argv[1]) === 'security') {
  if (args[0] === 'find-generic-password') {
    if (!fs.existsSync(file('keychain'))) process.exit(44);
    process.stdout.write(fs.readFileSync(file('keychain'), 'utf8') + '\\n');
  } else if (args[0] === '-i') {
    fs.writeFileSync(file('keychain'), /-w "([^"]+)"/.exec(fs.readFileSync(0, 'utf8'))[1]);
  }
  process.exit(0);
}
const command = args.slice(0, 2).join(' ');
if (command === 'repo view') console.log('example/spark');
else if (command === 'secret list') { if (fs.existsSync(file('secret'))) console.log('MACOS_SIGNING_KEY_BASE64'); }
else if (command === 'secret set') fs.writeFileSync(file('secret'), fs.readFileSync(0, 'utf8'));
else if (command === 'release view') {
  const folder = file(args[2]);
  if (!fs.existsSync(folder)) process.exit(1);
  const wanted = /name == "([^"]+)"/.exec(args.join(' '));
  if (wanted) console.log('sha256:' + require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(folder, wanted[1]))).digest('hex'));
  else console.log(fs.readdirSync(folder).join('\\n'));
} else if (command === 'release upload') {
  const target = path.join(file(args[2]), path.basename(args[3]));
  if (fs.existsSync(target) && !args.includes('--clobber')) process.exit(1);
  fs.copyFileSync(args[3], target);
  log('upload ' + path.basename(args[3]));
} else if (command === 'run list') { if (fs.existsSync(file('waiting-run'))) console.log('77'); }
else if (command === 'run cancel') { fs.rmSync(file('waiting-run')); log('cancel ' + args[2]); }
else if (command === 'run view') console.log(fs.existsSync(file('waiting-run')) ? 'queued' : 'completed');
else process.exit(64);
`;

// curl: example/spark comes from $FAKE_STATE and says 0.4.0 is the latest. Anything else is real.
const fakeCurl = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find((arg) => /^(https|file):/.test(arg));
if (!url.includes('example/spark')) {
  process.exit(require('node:child_process').spawnSync('/usr/bin/curl', args, { stdio: 'inherit' }).status);
}
const output = args.includes('-o') ? args[args.indexOf('-o') + 1] : '';
const local = process.env.FAKE_STATE + '/' + url.split('/').slice(-2).join('/');
if (args.includes('-fsSI')) process.stdout.write('location: ' + url.replace('latest', 'tag/v0.4.0') + '\\n');
else if (url.endsWith('/releases/latest')) process.stdout.write(url.replace('latest', 'tag/v0.4.0'));
else if (url.includes('api.github.com')) fs.writeFileSync(output, '    "tag_name": "v0.4.0",\\n    "tag_name": "v0.2.0",\\n');
else if (args.includes('%{http_code}')) process.stdout.write(fs.existsSync(local) ? '200' : '404');
else if (!fs.existsSync(local)) process.exit(22);
else if (!output) process.stdout.write(fs.readFileSync(local));
else if (output !== '/dev/null') fs.copyFileSync(local, output);
`;

test('a Mac app keeps one identity from CI release to local release to upgrade', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 1_200_000
}, (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-release-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = path.join(base, 'project');
  const state = path.join(base, 'state');
  const bin = path.join(base, 'bin');
  const home = path.join(base, 'home');
  for (const folder of [state, bin, home]) fs.mkdirSync(folder);
  const ignored = new Set(['.git', 'node_modules', '.astro', '.vercel', 'dist', 'target', '__pycache__', '.DS_Store']);
  fs.cpSync(root, project, { recursive: true, filter: (item) => !ignored.has(path.basename(item)) });
  for (const name of ['gh', 'security']) fs.writeFileSync(path.join(bin, name), fake, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), fakeCurl, { mode: 0o755 });
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, FAKE_STATE: state };
  for (const name of ['GITHUB_ACTIONS', 'MACOS_SIGNING_KEY', 'MACOS_SIGNING_KEY_BASE64']) delete env[name];

  const attempt = (command, args, extra = {}) =>
    spawnSync(command, args, { cwd: project, encoding: 'utf8', env: { ...env, ...extra }, maxBuffer: 1 << 26 });
  const run = (command, args, extra) => {
    const result = attempt(command, args, extra);
    assert.equal(result.status, 0, command + ' ' + args.join(' ') + '\n' + result.stdout + result.stderr);
    return result.stdout + result.stderr;
  };
  const git = (...args) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args]);
  const read = (name) => fs.readFileSync(path.join(project, name), 'utf8');

  const identity = ['--cli-name', 'spark', '--github-owner', 'example', '--github-repo', 'spark',
    '--distribution', 'direct', '--macos-menubar', '--description', 'A test tool',
    '--canonical-url', 'https://spark.example.com'];
  if (rust) run('python3', ['scripts/bootstrap.py', ...identity]);
  else run(process.execPath, ['scripts/setup.js', '--binary-name', 'spark', '--go-module', 'github.com/example/spark', ...identity]);
  if (rust) assert.doesNotMatch(read('dist-workspace.toml'), /apple-darwin|post-announce/);
  assert.doesNotMatch(read('.github/workflows/release.yml'), /menubar|macos-/);

  // Signing setup
  run('git', ['init', '--quiet', '--bare', path.join(base, 'origin.git')]);
  git('init', '--quiet', '-b', 'main');
  git('remote', 'add', 'origin', path.join(base, 'origin.git'));
  assert.match(attempt('sh', ['docs/public/install.sh'], { HOME: home }).stderr, /no Mac release yet/);
  const said = run(process.execPath, ['scripts/provision-signing.mjs']);
  const secret = fs.readFileSync(path.join(state, 'secret'), 'utf8');
  assert.equal(secret, fs.readFileSync(path.join(state, 'keychain'), 'utf8'));
  assert.ok(!said.includes(secret));
  const certificate = read('apps/menubar/signing/release.pem');
  assert.match(certificate, /BEGIN CERTIFICATE/);
  assert.doesNotMatch(certificate, /PRIVATE/);
  const pin = /^certificate='([0-9a-f]{40})'$/m.exec(read('docs/public/install.sh'))[1];
  run(process.execPath, ['scripts/provision-signing.mjs']);
  assert.equal(read('apps/menubar/signing/release.pem'), certificate, 'a second run must keep the certificate');

  const release = (version) => {
    if (rust) {
      for (const name of ['Cargo.toml', 'Cargo.lock']) {
        fs.writeFileSync(path.join(project, name), read(name)
          .replace(/(name = "spark"\nversion = )"[^"]+"/, '$1"' + version + '"'));
      }
    }
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', version);
    git('tag', 'v' + version);
    git('push', '--quiet', 'origin', 'main', 'v' + version);
  };
  const log = () => fs.existsSync(path.join(state, 'log')) ? fs.readFileSync(path.join(state, 'log'), 'utf8') : '';
  const script = 'scripts/release-mac.sh';
  // The CLI of a Rust project comes from a Linux job. A native build of the same tag stands in for it.
  const cli = () => {
    if (!rust) return [];
    const target = process.env.CARGO_TARGET_DIR ?? path.join(project, 'target');
    run('cargo', ['build', '--locked', '--release', '--bin', 'spark'], { CARGO_TARGET_DIR: target,
      RUSTFLAGS: '--remap-path-prefix=' + os.homedir() + '=/home --remap-path-prefix=' + project + '=/src' });
    fs.copyFileSync(path.join(target, 'release/spark'), path.join(base, 'spark'));
    return ['--cli', path.join(base, 'spark')];
  };
  const uploads = 'upload spark_darwin_arm64.tar.gz.sha256\nupload spark_darwin_arm64.tar.gz\n';

  // 0.1.0 from CI
  release('0.1.0');
  assert.match(attempt(script, ['0.1.0']).stderr, /no v0\.1\.0 release yet/);
  fs.mkdirSync(path.join(state, 'v0.1.0'));
  assert.match(attempt(script, ['v0.1.0'], { GITHUB_ACTIONS: 'true' }).stderr, /secret is missing/);
  if (rust) assert.match(attempt(script, ['0.1.0']).stderr, /pass --cli with the CLI from the cli job/);
  const published = run(script, ['v0.1.0', ...cli()], { GITHUB_ACTIONS: 'true', MACOS_SIGNING_KEY_BASE64: secret });
  assert.ok(!published.includes(secret));
  assert.equal(log(), uploads);
  assert.match(run(script, ['0.1.0']), /already has its Mac download/);
  assert.equal(log(), uploads, 'published downloads must never be replaced');

  // Install
  const download = (version) => ({ HOME: home, CLI_NO_LAUNCH: '1', CLI_VERSION: version,
    CLI_DOWNLOAD_BASE: 'file://' + path.join(state, 'v' + version) });
  const app = path.join(home, 'Applications/Spark.app');
  const inner = path.join(app, 'Contents/Helpers/spark');
  const command = path.join(home, '.local/bin/spark');
  const requirement = () => run('codesign', ['-d', '-r-', app]).split('\n').find((line) => line.startsWith('designated'));
  run('sh', ['docs/public/install.sh'], download('0.1.0'));
  assert.equal(fs.readlinkSync(command), inner);
  assert.match(run(command, ['--version'], { HOME: home }), /0\.1\.0/);
  const first = requirement();
  assert.ok(first.includes(pin));
  const menubar = path.join(app, 'Contents/MacOS/spark-menubar');
  assert.match(run(menubar, ['--check']), /app and its CLI are ready/);
  // Status only: turning it on would register a real login item on this Mac.
  assert.match(run(menubar, ['--launch-at-login', 'status']), /Launch at login: off/);
  assert.equal(attempt(menubar, ['--launch-at-login', 'maybe']).status, 2);
  assert.match(attempt('sh', ['docs/public/install.sh'], download('0.1.0')).stderr, /Already installed/);

  // 0.2.0 from this Mac, while a CI run is still waiting for a runner
  release('0.2.0');
  fs.mkdirSync(path.join(state, 'v0.2.0'));
  fs.writeFileSync(path.join(state, 'waiting-run'), '');
  run(script, ['0.2.0', ...cli()]);
  assert.equal(log(), uploads + 'cancel 77\n' + uploads);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);

  // Upgrade
  const upgrade = (version, extra) => attempt('sh', ['docs/public/install.sh', 'upgrade'],
    { ...download(version), CLI_UPGRADE_TARGET: inner, ...extra });
  const upgraded = upgrade('0.2.0');
  assert.equal(upgraded.status, 0, upgraded.stderr);
  assert.match(run(command, ['--version'], { HOME: home }), /0\.2\.0/);
  assert.equal(requirement(), first, 'macOS must see the upgrade as the same app');
  assert.deepEqual(fs.readdirSync(path.join(home, 'Applications')), ['Spark.app']);

  // An Intel Mac gets a clear answer and keeps what it has
  const intel = path.join(base, 'intel');
  fs.mkdirSync(intel);
  fs.writeFileSync(path.join(intel, 'sysctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const onIntel = upgrade('0.2.0', { PATH: intel + ':' + env.PATH });
  assert.notEqual(onIntel.status, 0);
  assert.match(onIntel.stderr, /needs a Mac with Apple silicon/);

  // An update interrupted while the app is swapped puts the installed app back
  const interrupting = path.join(base, 'interrupting');
  fs.mkdirSync(interrupting);
  fs.writeFileSync(path.join(interrupting, 'mv'),
    '#!/bin/sh\n/bin/mv "$@" || exit\ncase "$2" in */previous.app) kill -TERM "$PPID" ;; esac\n', { mode: 0o755 });
  assert.notEqual(upgrade('0.1.0', { PATH: interrupting + ':' + env.PATH }).status, 0);
  assert.match(run(command, ['--version'], { HOME: home }), /0\.2\.0/);
  assert.deepEqual(fs.readdirSync(path.join(home, 'Applications')), ['Spark.app']);

  // Refused downloads leave 0.2.0 in place
  const asset = 'spark_darwin_arm64.tar.gz';
  const bad = path.join(state, 'v0.3.0');
  fs.mkdirSync(bad);
  const work = path.join(base, 'forged');
  fs.mkdirSync(work);
  run('tar', ['-xzf', path.join(state, 'v0.2.0', asset), '-C', work]);
  run('codesign', ['--force', '--deep', '--sign', '-', path.join(work, 'Spark.app')]);
  run('tar', ['-czf', path.join(bad, asset), '-C', work, 'Spark.app', 'LICENSE'], { COPYFILE_DISABLE: '1' });
  const sum = createHash('sha256').update(fs.readFileSync(path.join(bad, asset))).digest('hex');
  fs.writeFileSync(path.join(bad, asset + '.sha256'), sum + '\n');
  assert.match(upgrade('0.3.0').stderr, /not signed with this project's release certificate/);
  fs.writeFileSync(path.join(bad, asset + '.sha256'), '0'.repeat(64) + '\n');
  assert.match(upgrade('0.3.0').stderr, /Checksum mismatch/);
  assert.match(upgrade('0.2.0', { CLI_UPGRADE_TARGET: path.join(project, 'LICENSE') }).stderr, /not inside Spark\.app/);
  assert.match(run(command, ['--version'], { HOME: home }), /0\.2\.0/);
  assert.equal(requirement(), first);

  // The newest release has no Mac download yet: a fresh install uses the one before it
  const second = path.join(base, 'second-home');
  fs.mkdirSync(second);
  run('sh', ['docs/public/install.sh'], { HOME: second, CLI_NO_LAUNCH: '1' });
  assert.match(run(path.join(second, '.local/bin/spark'), ['--version'], { HOME: second }), /0\.2\.0/);
  if (rust) {
    // The Rust CLI checks releases with curl too, so the same stand-in answers it.
    assert.match(run(path.join(second, '.local/bin/spark'), ['upgrade'], { HOME: second }), /0\.4\.0 is not out for macOS yet/);
  } else {
    assert.match(read('internal/upgrade/upgrade.go'), /const macApp = true/);
  }

  // Cleanup keeps what later releases need
  if (rust) run('just', ['bootstrap-clean']); else run(process.execPath, ['scripts/cleanup.js']);
  const recipes = read(rust ? 'Justfile' : 'Makefile');
  assert.match(recipes, /^release-mac/m);
  assert.doesNotMatch(recipes, /signing-provision/);
  assert.equal(fs.existsSync(path.join(project, 'scripts/provision-signing.mjs')), false);
  assert.equal(fs.existsSync(path.join(project, 'scripts/direct-templates')), false);
  for (const name of [script, 'apps/menubar/build.sh', 'apps/menubar/signing/release.pem', '.github/workflows/release-macos.yml']) {
    assert.ok(fs.existsSync(path.join(project, name)), name);
  }
});
