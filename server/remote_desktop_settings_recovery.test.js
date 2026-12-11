import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';

const local = { physical_host_id: 'a'.repeat(64), interactive_session_id: '1' };
const stateRoot = label => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb-${label}-`));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  return root;
};
const settingsPath = root => path.join(root, 'desktop-installation.json');
const intentPath = root => path.join(root, 'desktop-installation.intent.json');
const make = root => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
  env: { HASHI_WORKBENCH_STATE_DIR: root, HASHI_WORKBENCH_DESKTOP: '1' },
  registry: { list: () => [] }, gateway: {} });

// Every invalid settings representation must never fall through to the
// Windows default of enabled:true. The essential assertion is:
// explicitly disabled -> corrupt settings -> restart must never become
// enabled without an explicit new user action.
const corruptRepresentations = [
  ['invalid JSON syntax', '{not valid json'],
  ['valid JSON string', '"broken"'],
  ['valid JSON number', '123'],
  ['valid JSON boolean true', 'true'],
  ['valid JSON boolean false', 'false'],
  ['JSON null', 'null'],
  ['empty object', '{}'],
  ['empty array', '[]'],
  ['wrong schema version', JSON.stringify({ schema_version: 3, enabled: true, user_selected: true, revision: 2 })],
  ['invalid property types', JSON.stringify({ schema_version: 2, enabled: 'yes', user_selected: false, revision: 0 })],
  ['non-integer revision', JSON.stringify({ schema_version: 2, enabled: true, user_selected: false, revision: 1.5 })],
  ['missing required fields', JSON.stringify({ schema_version: 2, enabled: true })],
];
for (const [name, content] of corruptRepresentations) {
  test(`corrupt settings (${name}) fail safe to an explicit recovery state instead of re-enabling`, t => {
    const root = stateRoot(`corrupt-${name.slice(0, 12).replace(/\W+/g, '-')}`);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(settingsPath(root), content);
    const installation = make(root);
    const status = installation.status();
    assert.equal(status.enabled, false, 'must never silently re-enable');
    assert.equal(status.user_selected, false);
    assert.equal(status.revision, 0);
    assert.equal(status.error_code, 'desktop_settings_recovery_required');
    assert.equal(installation.config.enabled, false);
    // The existing settings route is the explicit recovery mechanism: an
    // explicit new user choice restores service without any extra gate.
    const recovered = installation.setEnabled(true, { expectedRevision: 0 });
    assert.equal(recovered.enabled, true);
    assert.equal(recovered.error_code, '');
    assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, true);
  });
}

test('corrupt settings with a surviving disabled intent restore the explicit opt-out', t => {
  const root = stateRoot('corrupt-disabled-intent');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 3 }));
  fs.writeFileSync(settingsPath(root), '{"broken"');
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false);
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 3);
  assert.equal(status.error_code, 'desktop_disabled');
  // The surviving intent is authoritative and must not be overwritten with
  // platform defaults.
  const intent = JSON.parse(fs.readFileSync(intentPath(root), 'utf8'));
  assert.equal(intent.enabled, false);
  assert.equal(intent.revision, 3);
  // The main settings file is converged to the recovered choice.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
});

test('corrupt settings with a surviving enabled intent remain usable after restart', t => {
  const root = stateRoot('corrupt-enabled-intent');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: true, user_selected: true, revision: 3 }));
  fs.writeFileSync(settingsPath(root), '123');
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, true);
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 3);
  assert.equal(status.error_code, '');
});

test('a missing settings file restores the surviving disabled intent', t => {
  const root = stateRoot('missing-disabled-intent');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 2 }));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false);
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 2);
  assert.equal(status.error_code, 'desktop_disabled');
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
});

test('a missing settings file restores the surviving enabled intent', t => {
  const root = stateRoot('missing-enabled-intent');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: true, user_selected: true, revision: 2 }));
  const installation = make(root);
  assert.equal(installation.status().enabled, true);
  assert.equal(installation.status().error_code, '');
});

test('a newer intent marker is authoritative and is never overwritten with older settings', t => {
  const root = stateRoot('intent-newer');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), JSON.stringify({ schema_version: 2, enabled: true, user_selected: true, revision: 2, binding: null }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 3 }));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false, 'the newer explicit opt-out must win');
  assert.equal(status.revision, 3);
  const intent = JSON.parse(fs.readFileSync(intentPath(root), 'utf8'));
  assert.equal(intent.enabled, false);
  assert.equal(intent.revision, 3, 'intent must not be rewritten with older settings');
  // The main file converges forward to the newer intent.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).revision, 3);
});

test('a newer main settings file reflects the completed explicit choice and converges the stale intent', t => {
  const root = stateRoot('main-newer');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), JSON.stringify({ schema_version: 2, enabled: true, user_selected: true, revision: 3, binding: null }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 2 }));
  const installation = make(root);
  assert.equal(installation.status().enabled, true);
  assert.equal(installation.status().revision, 3);
  const intent = JSON.parse(fs.readFileSync(intentPath(root), 'utf8'));
  assert.equal(intent.enabled, true);
  assert.equal(intent.revision, 3);
});

test('equal-revision disagreements resolve deterministically without broadening access', t => {
  const root = stateRoot('equal-revision');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), JSON.stringify({ schema_version: 2, enabled: true, user_selected: true, revision: 2, binding: null }));
  fs.writeFileSync(intentPath(root), JSON.stringify({ schema_version: 2, enabled: false, user_selected: true, revision: 2 }));
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false, 'opt-out wins equal-revision ties');
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 2);
  // Both files converge to the resolved non-broadened state.
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(intentPath(root), 'utf8')).enabled, false);
});

test('a partially completed persistence (failed intent write) cannot lose an explicit disable', t => {
  const root = stateRoot('partial-write-disable');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = make(root);
  assert.equal(first.status().enabled, true);
  // Simulate the intent-marker write failing after the main file landed.
  first.writeIntent = () => { throw new Error('simulated intent write failure'); };
  assert.throws(() => first.setEnabled(false, { expectedRevision: 0 }), /simulated intent write failure/);
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, false, 'main file carries the disable');
  // Restart: main (revision 1, disabled) is newer than the stale intent
  // (revision 0, enabled); the explicit opt-out must survive.
  const restarted = make(root);
  const status = restarted.status();
  assert.equal(status.enabled, false);
  assert.equal(status.user_selected, true);
  assert.equal(status.revision, 1);
});

test('a partially completed persistence (failed intent write) honours a completed explicit enable', t => {
  const root = stateRoot('partial-write-enable');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = make(root);
  first.setEnabled(false, { expectedRevision: 0 });
  first.writeIntent = () => { throw new Error('simulated intent write failure'); };
  assert.throws(() => first.setEnabled(true, { expectedRevision: 1 }), /simulated intent write failure/);
  assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), 'utf8')).enabled, true);
  const restarted = make(root);
  assert.equal(restarted.status().enabled, true);
  assert.equal(restarted.status().revision, 2);
});

test('explicit recovery through the settings route persists across restart', t => {
  const root = stateRoot('recovery-restart');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(settingsPath(root), '"broken"');
  const first = make(root);
  assert.equal(first.status().error_code, 'desktop_settings_recovery_required');
  assert.equal(first.setEnabled(true, { expectedRevision: 0 }).enabled, true);
  assert.equal(JSON.parse(fs.readFileSync(intentPath(root), 'utf8')).enabled, true);
  const restarted = make(root);
  assert.equal(restarted.status().enabled, true);
  assert.equal(restarted.status().error_code, '');
  assert.equal(restarted.status().revision, 1);
});

test('an unreadable settings file follows the same fail-safe recovery as corrupt content', t => {
  const root = stateRoot('unreadable-settings');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A directory cannot be parsed as the settings file: readFileSync raises a
  // non-ENOENT error, which classifies as unreadable.
  fs.mkdirSync(settingsPath(root), { recursive: true });
  const installation = make(root);
  const status = installation.status();
  assert.equal(status.enabled, false);
  assert.equal(status.error_code, 'desktop_settings_recovery_required');
});
