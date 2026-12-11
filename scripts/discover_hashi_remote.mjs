#!/usr/bin/env node

import { HashiConnectionRegistry } from '../server/hashi_connections.js';
import { discoverConfiguredHashiRemotes } from '../server/hashi_remote_discovery.js';

async function main() {
  const registry = new HashiConnectionRegistry({ env: process.env });
  const knownConnections = registry.list();
  const activeConnectionId = registry.active()?.id || '';
  if (!registry.sharedToken()) {
    process.stdout.write(JSON.stringify(registry.load()));
    return;
  }
  const directoryConnections = [
    ...knownConnections.filter((connection) => connection.id === activeConnectionId),
    ...knownConnections.filter((connection) => connection.id !== activeConnectionId),
  ];
  const discovered = await discoverConfiguredHashiRemotes({
    env: process.env,
    sharedToken: registry.sharedToken(),
    fromInstance: process.env.HASHI_WORKBENCH_CLIENT_ID || 'WORKBENCH',
    timeoutMs: process.env.HASHI_WORKBENCH_DISCOVERY_TIMEOUT_MS || 5_000,
    directoryConnections,
  });
  process.stdout.write(JSON.stringify(discovered));
}

main().catch((error) => {
  process.stderr.write(`HASHI Remote discovery failed: ${String(error?.message || error)}\n`);
  process.exitCode = 1;
});
