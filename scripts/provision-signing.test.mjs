import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { provision } from './provision-signing.mjs';

const mac = { skip: process.platform !== 'darwin' };

function fixture(t, { repo = 'example/spark', secret = '', keychain = '', locked = false } = {}) {
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), 'signing-provision-'));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true }));
  mkdirSync(path.join(projectRoot, 'docs/public'), { recursive: true });
  writeFileSync(path.join(projectRoot, 'docs/public/install.sh'), "before\ncertificate=''\nafter\n");
  const world = { secret, keychain, arguments: [], lines: [] };
  const command = (name, args, { input } = {}) => {
    world.arguments.push(args.join(' '));
    if (name === 'gh') {
      if (args[0] === 'repo') return { status: 0, stdout: repo + '\n' };
      if (args[1] === 'list') return { status: 0, stdout: world.secret ? 'OTHER\nMACOS_SIGNING_KEY_BASE64\n' : 'OTHER\n' };
      world.secret = input;
      return { status: 0, stdout: '' };
    }
    if (name === 'security') {
      if (locked) return { status: 36, stdout: '' };
      if (args[0] === '-i') { world.keychain = /-w "([^"]+)"/.exec(input)[1]; return { status: 0, stdout: '' }; }
      return world.keychain ? { status: 0, stdout: world.keychain + '\n' } : { status: 44, stdout: '' };
    }
    const result = spawnSync(name, args, { encoding: 'utf8', input });
    return { status: result.status, stdout: result.stdout };
  };
  const go = (...args) => provision({ args, command, projectRoot, log: (line) => world.lines.push(line) });
  const pem = path.join(projectRoot, 'apps/menubar/signing/release.pem');
  return { world, go, pem, installer: () => readFileSync(path.join(projectRoot, 'docs/public/install.sh'), 'utf8') };
}

test('creates one long-lived certificate and never exposes the key', mac, (t) => {
  const { world, go, pem, installer } = fixture(t);
  go();
  const certificate = new X509Certificate(readFileSync(pem));
  assert.ok(new Date(certificate.validTo).getFullYear() - new Date().getFullYear() >= 20);
  assert.equal(world.secret, world.keychain);
  assert.ok(certificate.checkPrivateKey(createPrivateKey({
    key: Buffer.from(world.secret, 'base64'), format: 'der', type: 'pkcs8'
  })));
  assert.ok(installer().includes("certificate='" + certificate.fingerprint.replaceAll(':', '').toLowerCase() + "'"));
  for (const text of [...world.arguments, ...world.lines]) assert.ok(!text.includes(world.secret));
  const before = [readFileSync(pem, 'utf8'), world.secret, installer()];
  go();
  assert.deepEqual([readFileSync(pem, 'utf8'), world.secret, installer()], before);
});

test('restores a missing GitHub secret from the Keychain', mac, (t) => {
  const { world, go } = fixture(t);
  go();
  const key = world.secret;
  world.secret = '';
  go();
  assert.equal(world.secret, key);
});

test('never replaces a certificate whose other half is missing', mac, (t) => {
  const { world, go, pem } = fixture(t);
  go();
  const certificate = readFileSync(pem, 'utf8');
  world.keychain = '';
  assert.throws(() => go(), /does not have the key/);
  assert.equal(readFileSync(pem, 'utf8'), certificate);
  rmSync(pem);
  assert.throws(() => go(), /Restore that file from Git history/);
  assert.equal(existsSync(pem), false);
});

test('a locked Keychain, the source template and --check change nothing', (t) => {
  const locked = fixture(t, { locked: true });
  assert.throws(() => locked.go(), /Cannot read the login Keychain/);
  const template = fixture(t, { repo: 'amxv/Rust-CLI-template' });
  assert.throws(() => template.go(), /Refusing/);
  const checked = fixture(t);
  checked.go('--check');
  for (const { world, pem } of [locked, template, checked]) {
    assert.equal(world.secret + world.keychain, '');
    assert.equal(existsSync(pem), false);
  }
});
