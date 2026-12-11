'use strict';
// Workbench publishes its own Agent bridge descriptor beside the embedded
// browser's. An Agent reads exactly one configured file and requires it to name
// the HASHI instance this desktop is bound to, so a descriptor left behind by an
// earlier run (or one describing somebody else's bridge) must never be trusted:
// it is removed at start-up and only the current process may publish it.
const fs = require('node:fs');
const path = require('node:path');

const DESCRIPTOR_NAME = 'workbench-agent-bridge.json';
const BRIDGE_DESCRIPTOR_NAME = 'agent-bridge.json';

function descriptorPath(bridgeDirectory) {
  return path.join(bridgeDirectory, DESCRIPTOR_NAME);
}

function bridgeDescriptorPath(bridgeDirectory) {
  return path.join(bridgeDirectory, BRIDGE_DESCRIPTOR_NAME);
}

function clearDescriptor(file) {
  try {
    fs.unlinkSync(file);
    return { cleared: true };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { cleared: false, reason: 'absent' };
    return { cleared: false, reason: String((error && error.code) || 'unlink_failed') };
  }
}

// Copies the live bridge descriptor (endpoint, transport, auth file, bridge
// instance, pid) and adds the HASHI instance the desktop is bound to. Returns a
// result instead of throwing so callers can report why nothing was published.
function publishDescriptor({ bridgeDirectory, instanceId, ownerPid = process.pid } = {}) {
  if (!bridgeDirectory) return { published: false, reason: 'bridge_directory_unavailable' };
  if (!instanceId) return { published: false, reason: 'instance_unbound' };
  let descriptor;
  try {
    descriptor = JSON.parse(fs.readFileSync(bridgeDescriptorPath(bridgeDirectory), 'utf8'));
  } catch (error) {
    return { published: false, reason: 'bridge_descriptor_absent' };
  }
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
    return { published: false, reason: 'bridge_descriptor_invalid' };
  }
  // A descriptor naming another process belongs to a bridge that is already
  // gone; publishing it would hand Agents a dead endpoint.
  if (Number(descriptor.pid) !== Number(ownerPid)) {
    return { published: false, reason: 'bridge_descriptor_stale' };
  }
  const file = descriptorPath(bridgeDirectory);
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(bridgeDirectory, { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ ...descriptor, hashi_instance_id: instanceId }, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {}
    return { published: false, reason: String((error && error.code) || 'descriptor_write_failed') };
  }
  return { published: true, file, enabled: descriptor.enabled === true };
}

module.exports = {
  BRIDGE_DESCRIPTOR_NAME,
  DESCRIPTOR_NAME,
  bridgeDescriptorPath,
  clearDescriptor,
  descriptorPath,
  publishDescriptor,
};