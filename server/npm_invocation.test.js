import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { npmCliCandidates, resolveNpmInvocation } from '../scripts/npm_invocation.mjs';

test('the bundled npm is looked for beside node and in the install prefix', () => {
  const candidates = npmCliCandidates('/opt/node/bin/node');
  const dir = path.dirname('/opt/node/bin/node');
  assert.equal(candidates[0], path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  assert.equal(candidates[1], path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
});

test('the portable Windows runtime runs its bundled npm-cli.js through node', () => {
  const execPath = path.join('C:', 'runtime', 'node.exe');
  const invocation = resolveNpmInvocation({
    execPath,
    platform: 'win32',
    exists: (candidate) => candidate === npmCliCandidates(execPath)[0],
  });
  assert.equal(invocation.kind, 'cli');
  assert.equal(invocation.command, execPath);
  assert.deepEqual(invocation.args, [npmCliCandidates(execPath)[0]]);
});

test('an ordinary Linux install finds npm under the prefix lib directory', () => {
  const execPath = '/opt/hostedtoolcache/node/22.20.0/x64/bin/node';
  const prefixCli = npmCliCandidates(execPath)[1];
  const invocation = resolveNpmInvocation({
    execPath,
    platform: 'linux',
    exists: (candidate) => candidate === prefixCli,
  });
  assert.equal(invocation.kind, 'cli');
  assert.deepEqual(invocation.args, [prefixCli]);
});

test('without a bundled npm the fallback is the platform shim, never npm.cmd off Windows', () => {
  const missing = () => false;
  assert.equal(resolveNpmInvocation({ execPath: '/usr/bin/node', platform: 'linux', exists: missing }).command, 'npm');
  assert.equal(resolveNpmInvocation({ execPath: '/usr/local/bin/node', platform: 'darwin', exists: missing }).command, 'npm');
  assert.equal(resolveNpmInvocation({ execPath: 'C:/node/node.exe', platform: 'win32', exists: missing }).command, 'npm.cmd');
});