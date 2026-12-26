// Installs and upgrades the command of a direct project for real: dist builds two releases of it and
// their installers, and a stand-in for curl serves them the way GitHub and the project's website do.
// It checks which file a user's shell ends up running, and that file's version.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';

// Releases are in $FAKE_STATE/vX.Y.Z and the newest version is in $FAKE_STATE/latest.
const fakeCurl = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const url = args.find((arg) => arg.startsWith('https://'));
const output = args.includes('-o') ? args[args.indexOf('-o') + 1] : '';
const { FAKE_STATE: state, FAKE_SITE: site } = process.env;
const latest = 'v' + fs.readFileSync(path.join(state, 'latest'), 'utf8');
const releases = 'https://github.com/example/spark/releases/';
let file = '';
if (url === releases + 'latest') {
  process.stdout.write('location: ' + releases + 'tag/' + latest + '\\n');
  process.exit(0);
} else if (url.startsWith(releases + 'latest/download/')) file = path.join(state, latest, path.basename(url));
else if (url.startsWith(releases + 'download/')) file = path.join(state, ...url.split('/').slice(-2));
else if (url === 'https://spark.example.com/install.sh') file = path.join(site, 'install.sh');
if (!file || !fs.existsSync(file)) { console.error('no such file: ' + url); process.exit(22); }
fs.copyFileSync(file, output);
`;

function setup(t, { menubar = false } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'installers-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const [project, state, bin, home] = ['project', 'state', 'commands', 'home'].map((name) => path.join(base, name));
  for (const folder of [state, bin, home]) fs.mkdirSync(folder);
  const ignored = new Set(['.git', 'node_modules', '.astro', '.vercel', 'dist', 'target', '__pycache__', '.DS_Store']);
  fs.cpSync(root, project, { recursive: true, filter: (item) => !ignored.has(path.basename(item)) });

  const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, { cwd: project, encoding: 'utf8', maxBuffer: 1 << 26, ...options });
    assert.equal(result.status, 0, command + ' ' + args.join(' ') + '\n' + result.stdout + result.stderr + (result.error ?? ''));
    return result.stdout + result.stderr;
  };
  run('python3', ['scripts/bootstrap.py', '--cli-name', 'spark', '--github-owner', 'example', '--github-repo', 'spark',
    '--distribution', 'direct', '--description', 'A test tool', '--homepage', 'https://spark.example.com',
    '--canonical-url', 'https://spark.example.com', ...(menubar ? ['--macos-menubar'] : [])]);
  const git = (...args) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args]);
  git('init', '--quiet');
  const host = /^host: (.+)$/m.exec(run('rustc', ['-vV']))[1].trim();

  const publish = (version) => {
    for (const name of ['Cargo.toml', 'Cargo.lock']) {
      const file = path.join(project, name);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(name = "spark"\r?\nversion = )"[^"]+"/, '$1"' + version + '"'));
    }
    git('add', '-A');
    git('commit', '--quiet', '-m', version); // dist packs the committed source too.
    run('dist', ['build', '--artifacts=all', '--target', host, '--tag', 'v' + version]);
    fs.cpSync(path.join(project, 'target/distrib'), path.join(state, 'v' + version), { recursive: true });
    fs.writeFileSync(path.join(state, 'latest'), version);
  };

  // A user's shell: its own home, and nothing from the environment of this test.
  fs.writeFileSync(path.join(base, 'curl.cjs'), fakeCurl);
  if (!windows) {
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nexec "' + process.execPath + '" "' + base + '/curl.cjs" "$@"\n', { mode: 0o755 });
  }
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', FAKE_STATE: state, FAKE_SITE: path.join(project, 'docs/public') };
  const user = (command, args, extra = {}) => run(command, args, { cwd: home, env: { ...env, ...extra } });
  // What a new terminal runs for "spark": the file, and the version it reports.
  const resolved = () => user('sh', ['-lc', 'command -v spark && spark --version']).trim().split('\n');
  return { project, state, home, run, publish, user, resolved, installer: path.join(project, 'docs/public/install.sh') };
}

// The copy that upgrades used to leave in bin/bin/, next to a file of the user's.
function leaveStray(command) {
  const folder = path.join(path.dirname(command), 'bin');
  fs.mkdirSync(folder);
  for (const name of [path.basename(command), 'other']) fs.writeFileSync(path.join(folder, name), 'old');
  return folder;
}

test('a command without a Mac app is upgraded in place', { skip: windows, timeout: 1_200_000 }, (t) => {
  const { home, publish, user, resolved, installer } = setup(t);
  const command = path.join(home, '.cargo/bin/spark');
  publish('0.1.0');
  user('sh', [installer]);
  assert.deepEqual(resolved(), [command, 'spark 0.1.0']);

  publish('0.2.0');
  const stray = leaveStray(command);
  // These settings of the user's must not send the new version elsewhere.
  user(command, ['upgrade'], { SPARK_INSTALL_DIR: path.join(home, 'elsewhere'), CARGO_DIST_FORCE_INSTALL_DIR: path.join(home, 'elsewhere') });
  assert.deepEqual(resolved(), [command, 'spark 0.2.0']);
  assert.deepEqual(fs.readdirSync(stray), ['other'], 'only the stray copy may be removed');
  assert.equal(fs.existsSync(path.join(home, 'elsewhere')), false);
});

test('the Linux command of a menu bar project is installed and upgraded in place', {
  skip: process.platform !== 'linux', timeout: 1_200_000
}, (t) => {
  const { home, publish, user, resolved, installer } = setup(t, { menubar: true });
  const command = path.join(home, '.local/bin/spark');
  publish('0.1.0');
  const said = user('sh', [installer]);
  assert.ok(said.includes('Add ' + path.dirname(command) + ' to your PATH'), said);
  fs.writeFileSync(path.join(home, '.profile'), 'PATH="$HOME/.local/bin:$PATH"\n');
  assert.deepEqual(resolved(), [command, 'spark 0.1.0']);

  // A folder of the user's choice, with an unrelated program in its bin/
  const chosen = path.join(home, 'my tools');
  fs.mkdirSync(path.join(chosen, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(chosen, 'bin/spark'), 'something else');
  user('sh', [installer], { CLI_INSTALL_DIR: chosen });

  publish('0.2.0');
  const stray = leaveStray(command);
  user(command, ['upgrade']);
  assert.deepEqual(resolved(), [command, 'spark 0.2.0']);
  assert.deepEqual(fs.readdirSync(stray), ['other'], 'only the stray copy may be removed');
  user(path.join(chosen, 'spark'), ['upgrade']);
  assert.equal(user(path.join(chosen, 'spark'), ['--version']).trim(), 'spark 0.2.0');
  assert.equal(fs.readFileSync(path.join(chosen, 'bin/spark'), 'utf8'), 'something else');
});

test('a Windows command is upgraded in place', { skip: !windows, timeout: 1_200_000 }, (t) => {
  const { project, state, home, run, publish } = setup(t);
  const command = path.join(home, '.cargo', 'bin', 'spark.exe');
  // PowerShell finds this function before its own command of the same name.
  const wrapper = path.join(home, 'run.ps1');
  fs.writeFileSync(wrapper, 'function Invoke-WebRequest($Uri, $OutFile) { Copy-Item (Join-Path $env:FAKE_RELEASE (Split-Path -Leaf $Uri)) $OutFile }\n' +
    "$ErrorActionPreference = 'Stop'\n& '" + path.join(project, 'docs/public/install.ps1') + "' @args\n");
  const install = (version, ...args) => {
    const release = path.join(state, 'v' + version);
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper, ...args], { env: {
      ...process.env, CARGO_HOME: path.join(home, '.cargo'), LOCALAPPDATA: home, GITHUB_PATH: '', SPARK_NO_MODIFY_PATH: '1',
      FAKE_RELEASE: release, SPARK_DOWNLOAD_URL: pathToFileURL(release).href
    } });
  };
  publish('0.1.0');
  install('0.1.0');
  assert.equal(run(command, ['--version']).trim(), 'spark 0.1.0');

  publish('0.2.0');
  const stray = leaveStray(command);
  install('0.2.0', '-Upgrade', '-Target', command);
  assert.equal(run(command, ['--version']).trim(), 'spark 0.2.0');
  assert.deepEqual(fs.readdirSync(stray), ['other'], 'only the stray copy may be removed');
});
