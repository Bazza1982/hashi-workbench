import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(process.env.HASHI_WORKBENCH_UI_DIR || path.join(root, 'dist'));
const manifestName = 'workbench-build.json';
const manifestPath = path.join(dist, manifestName);

function git(...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function filesBelow(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesBelow(absolute);
    if (!entry.isFile() || absolute === manifestPath) return [];
    return [absolute];
  });
}

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  throw new Error('dist/index.html is missing; build the Workbench UI before writing identity.');
}

const sourceCommit = git('rev-parse', 'HEAD').toLowerCase();
if (!/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error('Workbench source commit is unavailable.');
const sourceBranch = git('branch', '--show-current') || 'detached';
const sourceDirty = Boolean(git('status', '--porcelain', '--untracked-files=normal'));
const files = filesBelow(dist).map((absolute) => {
  const content = fs.readFileSync(absolute);
  return {
    path: path.relative(dist, absolute).split(path.sep).join('/'),
    bytes: content.byteLength,
    sha256: sha256(content),
  };
}).sort((left, right) => left.path.localeCompare(right.path));
const index = files.find(file => file.path === 'index.html');

const manifest = {
  schema_version: 1,
  source_commit: sourceCommit,
  source_branch: sourceBranch,
  source_dirty: sourceDirty,
  built_at: new Date().toISOString(),
  index_sha256: index.sha256,
  files,
};
const temporary = `${manifestPath}.${process.pid}.tmp`;
fs.writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
fs.rmSync(manifestPath, { force: true });
fs.renameSync(temporary, manifestPath);
console.log(JSON.stringify({
  ok: true,
  source_commit: sourceCommit,
  source_branch: sourceBranch,
  source_dirty: sourceDirty,
  files: files.length,
}));
