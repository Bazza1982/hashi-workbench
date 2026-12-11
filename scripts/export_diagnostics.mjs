import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import debugLogging from '../debug_log.cjs';
import diskHygiene from '../server/disk_hygiene.js';

const { safe } = debugLogging;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.split('=');
  return [key, rest.join('=') || true];
}));
const includeContent = args.get('--include-content') === true || args.get('--include-content') === '1';
const explicitOut = args.get('--out');
const explicitLogDir = args.get('--log-dir');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.resolve(String(explicitOut || path.join(diskHygiene.resolveDiagnosticsDir({ root }), `workbench-diagnostics-${stamp}.zip`)));
const zip = new JSZip();

function digest(value) {
  return createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function run(command, commandArgs) {
  try { return execFileSync(command, commandArgs, { cwd: root, encoding: 'utf8', timeout: 5000 }).trim(); }
  catch { return ''; }
}

function candidateLogDirs() {
  const values = [
    explicitLogDir,
    process.env.HASHI_WORKBENCH_OBSERVABILITY_DIR,
    process.env.HASHI_WORKBENCH_STATE_DIR ? path.join(process.env.HASHI_WORKBENCH_STATE_DIR, 'logs') : '',
    path.join(root, 'state', 'logs'),
  ].filter(Boolean).map((value) => path.resolve(String(value)));
  return [...new Set(values)];
}

function sanitizeRow(line) {
  try {
    const parsed = JSON.parse(line);
    if (!includeContent && parsed && typeof parsed === 'object') delete parsed.debug_content;
    return JSON.stringify(safe(parsed));
  } catch {
    return JSON.stringify(safe({ malformed_log_line: true, preview: String(line).slice(0, 1000) }));
  }
}

function addLogFile(filePath, relative) {
  const stat = fs.statSync(filePath);
  const maximum = 25 * 1024 * 1024;
  const start = Math.max(0, stat.size - maximum);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (start > 0) lines.shift();
    zip.file(relative, `${lines.map(sanitizeRow).join('\n')}\n`);
    return lines.length;
  } finally { fs.closeSync(fd); }
}

const directories = candidateLogDirs();
const trackedStatus = run('git', ['status', '--porcelain', '--untracked-files=no'])
  .split(/\r?\n/).filter(Boolean);
const manifest = {
  schema_version: 1,
  generated_at: new Date().toISOString(),
  include_debug_content: includeContent,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  hostname_hash: `sha256:${digest(os.hostname())}`,
  repository_root_hash: `sha256:${digest(root)}`,
  cpu_count: os.cpus().length,
  total_memory_mb: Math.round(os.totalmem() / 1024 / 1024),
  source_commit: run('git', ['rev-parse', 'HEAD']),
  source_branch: run('git', ['branch', '--show-current']),
  tracked_dirty_count: trackedStatus.length,
  log_directory_count: directories.length,
  files: [],
};

for (const directory of directories) {
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) continue;
  const locationId = digest(directory).slice(0, 12);
  const files = fs.readdirSync(directory)
    .filter((name) => /\.jsonl(?:\.\d+)?$/i.test(name))
    .sort();
  for (const name of files) {
    const filePath = path.join(directory, name);
    const relative = `logs/${locationId}-${name}`;
    try {
      const lineCount = addLogFile(filePath, relative);
      manifest.files.push({ source_name: name, location_id: locationId, bundle_path: relative, line_count: lineCount });
    } catch (error) {
      manifest.files.push({
        source_name: name,
        location_id: locationId,
        error: String(error?.code || error?.name || 'diagnostic_log_read_failed').slice(0, 120),
      });
    }
  }
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
zip.file('manifest.json', JSON.stringify(safe(manifest), null, 2));
zip.file('runtime.json', JSON.stringify(safe({
  package: { name: packageJson.name, version: packageJson.version },
  env_flags: {
    content_logging_enabled: (
      process.env.HASHI_WORKBENCH_DEBUG_RUNTIME === '1'
      && process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING === '1'
    ),
    auto_discovery: process.env.HASHI_WORKBENCH_AUTO_DISCOVERY || null,
  },
}), null, 2));
zip.file('README.txt', [
  'HASHI Workbench diagnostics bundle',
  '',
  'Logs are re-sanitized during export. Full debug_content is excluded by default.',
  'Use --include-content only when you intentionally want content-bearing diagnostics in the bundle.',
  'Host and local directory identities are hashed. Absolute local paths are not included in the manifest.',
  'Secrets and binary bodies are redacted again by the shared logger sanitizer.',
].join('\n'));

fs.mkdirSync(path.dirname(output), { recursive: true });
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
fs.writeFileSync(output, bytes);
// Every default export adds a bundle and nothing used to remove the older ones,
// so the directory grew without a cap. Keep the newest few and never touch the
// file this run just wrote; hygiene must never fail an export.
//
// A manual `--out` writes exactly the file the person asked for and stops
// there: the directory it lands in may be the managed one, and sweeping it
// would delete archives nobody asked us to touch (round 3).
if (!explicitOut) {
  try {
    diskHygiene.sweepManagedDiagnostics(path.dirname(output), { keepPath: output });
  } catch { /* best effort */ }
}
process.stdout.write(`${output}\n`);
