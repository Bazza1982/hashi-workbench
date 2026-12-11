import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CHAT_PATH_PREFIX,
  composeChatPathTurn,
  identityMatches,
  parseChatPathAttachmentField,
  stripChatPathEnvelope,
  validateChatPathAttachments,
  windowsPathToWsl,
  wslPathToWindows,
} from './chat_path_attachments.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-path-'));
  const file = path.join(root, 'brief.txt');
  fs.writeFileSync(file, 'decision material', 'utf8');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return { file, root, stat: fs.statSync(file) };
}

test('local file and folder path directions are canonical, bounded, and not copied', (t) => {
  const { file, root, stat } = fixture(t);
  const attachments = validateChatPathAttachments([
    {
      attachment_id: '846f5472-69af-4db4-9a4d-028b1e991de3',
      path: file,
      name: 'brief.txt',
      size: stat.size,
      modified_at_ms: Math.round(stat.mtimeMs),
      is_dir: false,
      media_type: 'text/plain',
    },
    {
      attachment_id: '3a9cba3d-d5f5-41fe-9352-bec96fce841f',
      path: root,
      name: path.basename(root),
      size: 0,
      modified_at_ms: Math.round(fs.statSync(root).mtimeMs),
      is_dir: true,
    },
  ]);
  assert.equal(attachments.length, 2);
  assert.equal(attachments[0].accessible_path, fs.realpathSync(file));
  assert.equal(attachments[0].copied_or_uploaded_by_workbench, false);
  assert.equal(attachments[1].kind, 'folder');
});

test('changed paths and symbolic links fail closed', (t) => {
  const { file, root, stat } = fixture(t);
  assert.throws(() => validateChatPathAttachments([{
    attachment_id: '846f5472-69af-4db4-9a4d-028b1e991de3',
    path: file,
    size: stat.size + 1,
  }]), (error) => error.code === 'attachment_changed');

  const link = path.join(root, 'link.txt');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(file, link);
    symlinkCreated = true;
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
  }
  if (symlinkCreated) {
    assert.throws(() => validateChatPathAttachments([{
      attachment_id: '3a9cba3d-d5f5-41fe-9352-bec96fce841f',
      path: link,
    }]), (error) => error.code === 'attachment_symlink_not_allowed');
  }
});

// The identity of a selected object is not the device/inode pair: deleting a
// file and re-creating it recycles the freed inode number (ext4 does this on
// the very next allocation), so the replacement can carry the same pair as the
// object the user selected. The size and the times have to be part of it.
test('a recycled inode number is a different object once the times or size move', () => {
  const statics = {
    dev: 42n,
    ino: 9001n,
    size: 15n,
    mtimeNs: 1796132479509606927n,
    ctimeNs: 1796132479509606927n,
  };
  const fakeFs = (overrides) => {
    const stat = {
      ...statics,
      ...overrides,
      isFile: () => true,
      isDirectory: () => false,
    };
    return {
      lstatSync: () => ({ ...stat, isSymbolicLink: () => false }),
      realpathSync: (value) => value,
      statSync: () => stat,
    };
  };
  const selection = [{
    attachment_id: '846f5472-69af-4db4-9a4d-028b1e991de3',
    path: 'C:\\work\\brief.txt',
    reference_mode: 'snapshot',
  }];
  const validate = (overrides) => validateChatPathAttachments(selection, {
    fsImpl: fakeFs(overrides),
    platform: 'win32',
  })[0].target_identity;

  const selected = validate({});
  // A re-created object: same device, same recycled inode, same size, new times.
  const recreated = validate({ ctimeNs: 1796132479512578829n, mtimeNs: 1796132479512578829n });
  assert.equal(selected.device, recreated.device);
  assert.equal(selected.inode, recreated.inode);
  assert.equal(identityMatches(selected, recreated), false);

  const resized = validate({ size: 16n });
  assert.equal(identityMatches(selected, resized), false);
  assert.equal(identityMatches(selected, { ...selected }), true);

  // A filesystem that reports no nanosecond times yields no identity at all,
  // so the capture fails closed instead of comparing the weak pair.
  const noTimes = validateChatPathAttachments(selection, {
    fsImpl: {
      lstatSync: () => ({
        dev: 42n, ino: 9001n, size: 15n, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
      }),
      realpathSync: (value) => value,
      statSync: () => ({
        dev: 42n, ino: 9001n, size: 15n, isFile: () => true, isDirectory: () => false,
      }),
    },
    platform: 'win32',
  })[0];
  assert.equal(noTimes.target_identity, undefined);
});

test('path envelope preserves visible chat text and cross-platform directions', () => {
  assert.equal(windowsPathToWsl('C:\\Users\\<user>\\brief.docx'), '/mnt/c/Users/<user>/brief.docx');
  assert.equal(wslPathToWindows('/mnt/c/Users/<user>/brief.docx'), 'C:\\Users\\<user>\\brief.docx');
  assert.deepEqual(parseChatPathAttachmentField('[]'), []);
  const composed = composeChatPathTurn('Please review this.', [{
    attachment_id: '846f5472-69af-4db4-9a4d-028b1e991de3',
    path: 'C:\\brief.docx',
  }]);
  assert.equal(CHAT_PATH_PREFIX, '[WORKBENCH_LOCAL_PATH_DIRECTIONS]\n');
  assert.match(composed, /"copied_or_uploaded_by_workbench":false/);
  assert.doesNotMatch(composed, /hashi/iu);
  assert.ok(composed.startsWith(CHAT_PATH_PREFIX));
  assert.equal(stripChatPathEnvelope(composed), 'Please review this.');
});
