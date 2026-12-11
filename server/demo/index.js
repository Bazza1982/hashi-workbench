import { pathToFileURL } from 'node:url';
import { loadDemoConfig } from './config.js';
import { createDemoServer } from './server.js';
import { makeDemoObserver } from './observability.js';

export function startDemo(env = process.env) {
  const config = loadDemoConfig(env), observe = makeDemoObserver();
  const server = createDemoServer(config, { observe });
  server.on('error', () => { process.stderr.write('Workbench Demo listener failed. Check the dedicated port.\n'); process.exitCode = 1; });
  server.listen(config.port, config.host, () => observe({ event: 'ready', status: 200 }));
  const stop = () => { server.close(); const timer = setTimeout(() => server.closeAllConnections(), 30000); timer.unref(); };
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { startDemo(); } catch { process.stderr.write('Workbench Demo configuration is missing or unsafe. See docs/demo-mode/LOCAL_TESTING.md.\n'); process.exitCode = 1; }
}
