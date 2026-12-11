'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isBuiltin } = require('node:module');
const { MANIFEST_NAME, MANIFEST_SCHEMA_VERSION, inspectComponents } = require('./component_source.cjs');

function workbenchSourceCommit(repositoryRoot) {
  try {
    const commit = execFileSync('git', ['-C', repositoryRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', windowsHide: true,
    }).trim();
    if (/^[0-9a-f]{40}$/u.test(commit)) return commit.toLowerCase();
  } catch {
    // A non-git development checkout may still exercise the staging path.
  }
  return 'workbench-in-tree';
}

function manifestFiles(root) {
  const result = [];
  const pending = [''];
  while (pending.length) {
    const relativeDirectory = pending.pop();
    for (const entry of fs.readdirSync(path.join(root, relativeDirectory), { withFileTypes: true })) {
      const relative = path.join(relativeDirectory, entry.name);
      if (relative === MANIFEST_NAME) continue;
      const full = path.join(root, relative);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`Refusing to package symlinked component: ${relative}`);
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile()) result.push({
        path: relative.replaceAll('\\', '/'),
        size: stat.size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'),
      });
      else throw new Error(`Unsupported component entry: ${relative}`);
    }
  }
  return result.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Stage the Workbench-owned built-in browser from its in-tree source
 * (electron/desktop/browser). The browser is no longer supplied by a
 * submodule, so there is no pin to verify; its identity is Workbench's own
 * source commit.
 */
function stageComponents(repositoryRoot, destination) {
  const root = path.join(repositoryRoot, 'electron', 'desktop', 'browser');
  if (!fs.existsSync(path.join(root, 'embedded_browser_controller.js'))) {
    throw new Error('The Workbench built-in browser is missing from electron/desktop/browser.');
  }
  const pending = ['embedded_browser_controller.js', 'browser_preload.js', 'browser_extension_compatibility_preload.js'];
  const copied = new Set();
  function copy(relative) {
    const from = path.resolve(root, relative);
    if (!from.startsWith(`${root}${path.sep}`) || fs.lstatSync(from).isSymbolicLink()) {
      throw new Error(`Unsafe component dependency: ${relative}`);
    }
    const to = path.join(destination, relative);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    copied.add(relative);
    return fs.readFileSync(from, 'utf8');
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  while (pending.length) {
    const name = pending.pop();
    if (copied.has(name)) continue;
    const source = copy(name);
    if (!/\.[cm]?js$/i.test(name)) continue;
    for (const match of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const dependency = match[1];
      if (!dependency.startsWith('.')) {
        if (dependency !== 'electron' && !isBuiltin(dependency)) {
          throw new Error(`Component needs undeclared external dependency: ${dependency}`);
        }
        continue;
      }
      const relative = path.normalize(path.join(path.dirname(name), dependency));
      const resolved = [relative, `${relative}.js`, `${relative}.json`, path.join(relative, 'index.js')].find(p => fs.existsSync(path.join(root, p)) && fs.statSync(path.join(root, p)).isFile());
      if (!resolved) throw new Error(`Unresolved desktop component dependency: ${name} -> ${dependency}`);
      pending.push(resolved);
    }
  }
  for (const relative of ['renderer/browser', 'renderer/locales', 'renderer/design-system', 'assets']) {
    const from = path.join(root, relative);
    if (fs.existsSync(from)) {
      fs.cpSync(from, path.join(destination, relative), { recursive: true, dereference: false, filter: p => !fs.lstatSync(p).isSymbolicLink() });
    }
  }
  for (const relative of ['renderer/i18n.js', 'renderer/language_controller.js', 'renderer/theme_controller.js', 'renderer/themes.css']) {
    if (fs.existsSync(path.join(root, relative))) copy(relative);
  }
  copy('package.json');
  const files = manifestFiles(destination);
  fs.writeFileSync(path.join(destination, MANIFEST_NAME), JSON.stringify({
    schema_version: MANIFEST_SCHEMA_VERSION,
    commit: workbenchSourceCommit(repositoryRoot),
    entries: [...copied].sort(),
    files,
    runtime: 'workbench-only',
  }, null, 2));
  const inspection = inspectComponents({ stagedPath: destination });
  if (!inspection.ok) throw new Error(`Staged component validation failed: ${inspection.status} (${inspection.reasonCode})`);
  return { files: files.length, inspection };
}
module.exports = { stageComponents, manifestFiles };
