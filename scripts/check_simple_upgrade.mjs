import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

function run(args) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}

for (const name of fs.readdirSync('electron/desktop').filter((n) => n.endsWith('.cjs') && !n.includes('.test.'))) {
  run(['--check', `electron/desktop/${name}`]);
}
run(['--check', 'server/simple_upgrade_routes.js']);
run(['--check', 'server/simple_gateway.js']);
run([
  '--test',
  'electron/electron_contract.test.cjs',
  'src/layoutPolicy.test.js',
  'server/simple_gateway.test.js',
  'server/simple_upgrade_routes.test.js',
  'src/features/workbench-runtime/connectionTransitionIntegration.test.js',
  'shared/chat_draft_contract.test.js',
  'src/features/chat-panel/composerDraftPolicy.test.js',
]);
