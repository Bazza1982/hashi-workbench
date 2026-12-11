// Local isolated fixture launcher. Never import this from the production server.
import { startFakeHashi } from '../tests/demo-e2e/fakeHashi.js';
import { createDemoServer } from '../server/demo/server.js';
import { loadDemoConfig } from '../server/demo/config.js';
if (!process.argv.includes('--fixture-only')) throw new Error('Pass --fixture-only for synthetic local testing. Never expose this service publicly.');
const port = Number(process.env.DEMO_TEST_PORT || 4182);
const fake = await startFakeHashi({ delay: 300 });
const config = loadDemoConfig({ HASHI_DEMO_PORT: String(port), HASHI_DEMO_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
  HASHI_DEMO_API_ORIGIN: fake.origin, HASHI_DEMO_SERVICE_TOKEN: fake.token, HASHI_DEMO_PROFILE: process.env.HASHI_DEMO_PROFILE });
const server = createDemoServer(config, { observe: () => {} });
server.listen(port, '127.0.0.1', () => console.log('LOCAL FIXTURE ONLY: no HASHI, models, accounts or Worker capacity is being tested.'));
async function stop() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fake.close(); }
process.once('SIGINT', () => void stop()); process.once('SIGTERM', () => void stop());
