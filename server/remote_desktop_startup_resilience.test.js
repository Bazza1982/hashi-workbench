import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';
import { HashiConnectionRegistry, HashiGatewayClient } from './hashi_connections.js';

// Startup resilience: persistence or reconciliation failures on
// desktop-installation.intent.json (and the main settings file) must never
// escape the constructor and stop the whole Workbench server from starting.
// The decision logic is untouched: an explicit readable opt-out is always
// preserved and an unestablished intent fails closed with the explicit
// recovery status instead of the Windows default enabled:true.

const local = { physical_host_id: 'a'.repeat(64), interactive_session_id: '1' };
const stateRoot = label => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb-${label}-`));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  return root;
};
const settingsPath = root => path.join(root, 'desktop-installation.json');
const intentPath = root => path.join(root, 'desktop-installation.intent.json');
const validSettings = (enabled, revision = 2, userSelected = true) =>
  JSON.stringify({ schema_version: 2, enabled, user_selected: userSelected, revision, binding: null });
const make = (root, { registry, gateway } = {}) => new RemoteDesktopInstallation({
  platform: 'win32',
  hostIdentity: () => local,
  env: { HASHI_WORKBENCH_STATE_DIR: root, HASHI_WORKBENCH_DESKTOP: '1' },
  registry: registry || { list: () => [] },
  gateway: gateway || {},
});

test('valid main settings with an unwritable intent destination do not abort server initialisation', t => {
  const root = stateRoot('startup-intent-temp-blocked');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(true, 4));
  // The intent marker is missing but its temporary destination cannot be
  // written: a directory occupies the temp path, so the atomic marker write
  // fails on both Windows and POSIX.
  fs.mkdirSync(`${intentPath(root)}.${process.pid}.tmp`);
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, true, 'the readable main choice must be preserved');
  assert.equal(status.error_code, '');
  assert.equal(installation.config.revision, 4);
  // The main settings file is untouched by the failed marker write.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).revision, 4);
});

test('valid main settings with a directory at the intent marker path do not abort server initialisation', t => {
  const root = stateRoot('startup-intent-is-dir');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(true, 4));
  fs.mkdirSync(intentPath(root));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, true);
  assert.equal(status.error_code, '');
  assert.equal(installation.config.revision, 4);
  assert.ok(fs.statSync(intentPath(root)).isDirectory());
});

test('corrupt main settings with a surviving disabled intent survive when the intent marker cannot be persisted', t => {
  const root = stateRoot('startup-corrupt-restore-intent-blocked');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), '{broken');
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 3 }));
  // The disabled intent stays readable, but its temporary destination is a
  // directory: the marker persistence step fails on both Windows and POSIX.
  fs.mkdirSync(`${intentPath(root)}.${process.pid}.tmp`);
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false, 'the readable explicit opt-out must be preserved');
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 3);
  assert.equal(status.error_code, 'desktop_disabled');
  // The main settings file converges to the recovered disabled choice.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
});

test('corrupt main settings with a surviving disabled intent survive when the main settings cannot be persisted', t => {
  const root = stateRoot('startup-corrupt-restore-main-blocked');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // The main settings path is a directory: it reads as unreadable and the
  // restoration write can never succeed.
  fs.mkdirSync(settingsPath(root));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 3 }));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false, 'the readable explicit opt-out must be preserved');
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 3);
  assert.equal(status.error_code, 'desktop_disabled');
  assert.ok(fs.statSync(settingsPath(root)).isDirectory());
});

test('explicitly disabled settings with an unwritable intent marker stay disabled without aborting startup', t => {
  const root = stateRoot('startup-disabled-intent-blocked');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(false, 5));
  fs.mkdirSync(intentPath(root));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false, 'never silently re-enable when persistence fails');
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 5);
  assert.equal(status.error_code, 'desktop_disabled');
  // The explicit opt-out remains durable in the main settings file.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
});

test('ordinary writable settings and marker keep working unchanged', t => {
  const root = stateRoot('startup-writable');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(true, 2));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, true);
  assert.equal(status.error_code, '');
  const intent = JSON.parse(fs.readFileSync(intentPath(root), 'utf8'));
  assert.equal(intent.enabled, true);
  assert.equal(intent.revision, 2);
});

test('real server dependencies (HashiConnectionRegistry + HashiGatewayClient) survive intent-marker write failure', t => {
  const root = stateRoot('startup-real-deps');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(true, 4));
  fs.mkdirSync(intentPath(root));
  // Same wiring as server/index.js: real registry and gateway instances.
  const registry = new HashiConnectionRegistry({ env: { HASHI_WORKBENCH_STATE_DIR: root } });
  const gateway = new HashiGatewayClient({ registry });
  const installation = make(root, { registry, gateway });
  const status = installation.status();
  assert.equal(status.enabled, true);
  assert.equal(status.error_code, '');
  assert.equal(typeof status.revision, 'number');
  assert.equal(typeof status.bound_instance, 'string');
});

test('runtime persistence failures still surface to the settings route instead of being swallowed', t => {
  const root = stateRoot('startup-runtime-surfaces');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), validSettings(false, 5));
  fs.mkdirSync(intentPath(root));
  const installation = make(root);
  assert.equal(installation.status().enabled, false);
  // Startup survived, but an explicit user change that cannot be persisted
  // must still fail loudly on the settings route.
  assert.throws(() => installation.setEnabled(true, { expectedRevision: 5 }));
});
