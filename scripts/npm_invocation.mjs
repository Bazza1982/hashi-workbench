// Where does npm live? The updater used to assume one layout only, and its
// fallback was the Windows shim `npm.cmd` - which does not exist on Linux, so
// `npm ci` in staging failed with ENOENT on CI even though it worked on the
// Windows portable runtime.
//
// Two bundled layouts exist in practice:
//   * portable Windows runtime: <dir-of-node>/node_modules/npm/bin/npm-cli.js
//   * ordinary install (Linux/macOS, GitHub setup-node): <prefix>/lib/node_modules/npm/bin/npm-cli.js
// When neither is present, the platform's PATH shim is the only option:
// `npm.cmd` on Windows, `npm` everywhere else.
import fs from 'node:fs';
import path from 'node:path';

export function npmCliCandidates(execPath) {
  const dir = path.dirname(execPath);
  return [
    path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
}

export function resolveNpmInvocation({ execPath = process.execPath, platform = process.platform, exists = fs.existsSync } = {}) {
  for (const candidate of npmCliCandidates(execPath)) {
    if (exists(candidate)) return { kind: 'cli', command: execPath, args: [candidate] };
  }
  return { kind: 'shim', command: platform === 'win32' ? 'npm.cmd' : 'npm', args: [] };
}