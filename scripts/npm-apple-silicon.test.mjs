import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./npm-apple-silicon.mjs', import.meta.url));
const workflow = readFileSync(new URL('../.github/workflows/publish-npm.yml', import.meta.url), 'utf8');

// The parts of dist 0.32's binary.js that choose the download.
const installer = `const os = require("os");
const error = (msg) => {
  console.error(msg);
  process.exit(1);
};
const { name, supportedPlatforms } = require("./package.json");
const getPlatform = () => {
  const rawOsType = os.type();
  const rawArchitecture = os.arch();
  let osType = { Darwin: "apple-darwin", Linux: "unknown-linux-gnu", Windows_NT: "pc-windows-msvc" }[rawOsType];
  let arch = "";
  switch (rawArchitecture) {
    case "x64":
      arch = "x86_64";
      break;
    case "arm64":
      arch = "aarch64";
      break;
  }

  if (rawOsType === "Linux") {
    osType = "unknown-linux-gnu";
  }

  const targetTriple = arch + "-" + osType;
  if (!supportedPlatforms.includes(targetTriple)) error(targetTriple + " is not supported by " + name);
  return targetTriple;
};
console.log(getPlatform());
`;

// Stands in for the computer that npm installs on.
const computer = `const os = require("node:os");
os.type = () => process.env.TEST_OS;
os.arch = () => process.env.TEST_ARCH;
require("node:child_process").spawnSync = (command) => {
  if (command !== "/usr/sbin/sysctl") throw new Error(command);
  return { stdout: process.env.TEST_CHIP };
};
`;

function fixture(t, source = installer) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'npm-apple-silicon-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'package');
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: '@example/spark-cli', bin: { spark: 'run-spark.js' },
    supportedPlatforms: ['aarch64-apple-darwin', 'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc']
  }));
  writeFileSync(path.join(directory, 'binary.js'), source);
  writeFileSync(path.join(root, 'computer.cjs'), computer);
  return root;
}

function install(root, system, arch, chip) {
  const { status, stdout, stderr } = spawnSync(process.execPath,
    ['-r', path.join(root, 'computer.cjs'), path.join(root, 'package/binary.js')],
    { encoding: 'utf8', env: { ...process.env, TEST_OS: system, TEST_ARCH: arch, TEST_CHIP: chip } });
  return { status, output: (stdout + stderr).trim() };
}

test('the npm installer asks a Mac for its chip', (t) => {
  const root = fixture(t);
  assert.equal(install(root, 'Darwin', 'x64', '1\n').status, 1, 'dist handles Rosetta itself now: drop this script');
  const patched = spawnSync(process.execPath, [script, path.join(root, 'package')], { encoding: 'utf8' });
  assert.equal(patched.status, 0, patched.stderr);

  const works = (target) => ({ status: 0, output: target });
  assert.deepEqual(install(root, 'Darwin', 'arm64', ''), works('aarch64-apple-darwin'));
  assert.deepEqual(install(root, 'Darwin', 'x64', '1\n'), works('aarch64-apple-darwin'), 'Node under Rosetta');
  assert.deepEqual(install(root, 'Darwin', 'x64', ''), { status: 1, output: 'spark needs a Mac with Apple silicon.' });
  assert.deepEqual(install(root, 'Linux', 'x64', ''), works('x86_64-unknown-linux-gnu'));
  assert.deepEqual(install(root, 'Linux', 'arm64', ''), works('aarch64-unknown-linux-gnu'));
  assert.deepEqual(install(root, 'Windows_NT', 'x64', ''), works('x86_64-pc-windows-msvc'));
});

test('an installer of another shape stops the release unchanged', (t) => {
  const other = installer.replace('if (rawOsType === "Linux")', 'if (isLinux)');
  const root = fixture(t, other);
  const result = spawnSync(process.execPath, [script, path.join(root, 'package')], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not the installer this script knows/);
  assert.equal(readFileSync(path.join(root, 'package/binary.js'), 'utf8'), other);
});

test('the workflow publishes the changed package', { skip: process.platform === 'win32' || !spawnSync('jq', ['--version']).stdout }, (t) => {
  const root = fixture(t);
  mkdirSync(path.join(root, 'npm'));
  mkdirSync(path.join(root, 'scripts'));
  mkdirSync(path.join(root, 'bin'));
  assert.equal(spawnSync('tar', ['-czf', 'npm/spark-npm-package.tar.gz', 'package'], { cwd: root }).status, 0);
  writeFileSync(path.join(root, 'scripts/npm-apple-silicon.mjs'), readFileSync(script));
  writeFileSync(path.join(root, 'bin/npm'),
    '#!/bin/sh\necho "$@" > "$ROOT/npm-arguments"\nfor last; do :; done\ncp "$last" "$ROOT/published.tgz"\n', { mode: 0o755 });
  const job = workflow.slice(workflow.lastIndexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const publish = (artifacts) => spawnSync('bash', ['-c', job], { cwd: root, encoding: 'utf8', env: {
    ...process.env, ROOT: root, TMPDIR: root, PATH: path.join(root, 'bin') + ':' + process.env.PATH,
    PLAN: JSON.stringify({ releases: [{ artifacts }] })
  } });

  assert.notEqual(publish(['source.tar.gz']).status, 0, 'a release without an npm package must not pass');
  assert.equal(existsSync(path.join(root, 'published.tgz')), false);

  const result = publish(['source.tar.gz', 'spark-npm-package.tar.gz']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(path.join(root, 'npm-arguments'), 'utf8'), /^publish --access public /);
  rmSync(path.join(root, 'package'), { recursive: true });
  assert.equal(spawnSync('tar', ['-xzf', 'published.tgz'], { cwd: root }).status, 0);
  assert.equal(install(root, 'Darwin', 'x64', '1\n').output, 'aarch64-apple-darwin');
});
