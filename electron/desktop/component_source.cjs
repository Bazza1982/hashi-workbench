'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST_NAME = 'COMPONENT_SOURCE.json';
const MANIFEST_SCHEMA_VERSION = 1;

// The built-in browser is Workbench-owned source that lives in-tree under
// electron/desktop/browser (previously supplied by a now-retired external
// Workbench submodule). Its identity is Workbench's own revision, so there is
// no separate pin or submodule commit to verify.
const BROWSER_COMPONENT_REL = path.join('electron', 'desktop', 'browser');

const REQUIRED_BROWSER_FILES = Object.freeze([
  'embedded_browser_controller.js',
  'browser_preload.js',
  'browser_extension_compatibility_preload.js',
  path.join('renderer', 'browser', 'index.html'),
  path.join('renderer', 'i18n.js'),
  path.join('renderer', 'language_controller.js'),
  path.join('renderer', 'theme_controller.js'),
  path.join('renderer', 'themes.css'),
  path.join('renderer', 'locales', 'en.json'),
]);


const SOURCE_TYPES = Object.freeze({
  PACKAGED: 'packaged',
  STAGED: 'staged',
  TREE: 'tree',
});

const STATUS = Object.freeze({
  READY: 'ready',
  MISSING: 'missing',
  INCOMPLETE: 'incomplete',
  INVALID_MANIFEST: 'invalid_manifest',
  INSPECTION_FAILED: 'inspection_failed',
});

function resolveRepoRoot(startDir = __dirname) {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(current, 'package.json')) && fs.existsSync(path.join(current, 'electron'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(__dirname, '..', '..');
}

function resolvePackagedComponentRoot(moduleDir = __dirname) {
  const resolvedModuleDir = path.resolve(moduleDir);
  if (!/(?:^|[\\/])app\.asar(?:[\\/]|$)/iu.test(resolvedModuleDir)) return null;
  // package.cjs stages electron/desktop as app.asar/desktop and the Workbench
  // browser closure as its sibling app.asar/desktop-components.
  return path.resolve(resolvedModuleDir, '..', 'desktop-components');
}

function resolveTreeComponentRoot(repoRoot) {
  return path.join(repoRoot, BROWSER_COMPONENT_REL);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function normalizeManifestPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return null;
  const normalized = value.replaceAll('\\', '/');
  if (
    normalized.startsWith('/')
    || /^[A-Za-z]:\//u.test(normalized)
    || normalized.split('/').some(part => !part || part === '.' || part === '..')
  ) return null;
  return normalized;
}

function listManifestFiles(root) {
  const files = [];
  const pending = [''];
  const realRoot = fs.realpathSync(root);
  while (pending.length) {
    const relativeDirectory = pending.pop();
    const directory = path.join(root, relativeDirectory);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = path.join(relativeDirectory, entry.name);
      if (relative === MANIFEST_NAME) continue;
      const full = path.join(root, relative);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error('manifest_symlink_forbidden');
      const real = fs.realpathSync(full);
      if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) {
        throw new Error('manifest_path_escape');
      }
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile()) files.push(relative.replaceAll('\\', '/'));
      else throw new Error('manifest_entry_unsupported');
    }
  }
  return files.sort();
}

function verifyManifest(targetRoot, manifest) {
  if (
    Number(manifest?.schema_version) !== MANIFEST_SCHEMA_VERSION
    || typeof manifest?.commit !== 'string'
    || !Array.isArray(manifest?.files)
    || manifest.files.length === 0
  ) return 'manifest_schema_invalid';

  let actualFiles;
  try {
    actualFiles = listManifestFiles(targetRoot);
  } catch (error) {
    return String(error?.message || 'manifest_tree_invalid');
  }

  const entries = new Map();
  for (const item of manifest.files) {
    const relative = normalizeManifestPath(item?.path);
    const size = Number(item?.size);
    const sha256 = String(item?.sha256 || '').toLowerCase();
    if (!relative || !Number.isSafeInteger(size) || size < 0 || !/^[0-9a-f]{64}$/u.test(sha256) || entries.has(relative)) {
      return 'manifest_entry_invalid';
    }
    entries.set(relative, { size, sha256 });
  }

  if (actualFiles.length !== entries.size || actualFiles.some(relative => !entries.has(relative))) {
    return 'manifest_file_set_mismatch';
  }

  for (const relative of actualFiles) {
    const full = path.join(targetRoot, ...relative.split('/'));
    const expected = entries.get(relative);
    const stat = fs.statSync(full);
    if (stat.size !== expected.size || sha256File(full) !== expected.sha256) {
      return 'manifest_integrity_mismatch';
    }
  }
  return null;
}

function unavailable({
  status,
  sourceType,
  reasonCode,
  recoveryHint,
  missingFiles = [],
  root = null,
  browserAvailable = false,
  companionAvailable = false,
}) {
  return {
    ok: false,
    status,
    sourceType,
    browserAvailable,
    companionAvailable,
    reasonCode,
    recoveryHint,
    missingFiles: missingFiles.map(value => value.replaceAll('\\', '/')),
    root,
  };
}

function inspectComponentsUnchecked(options = {}) {
  const repoRoot = options.repositoryRoot ? path.resolve(options.repositoryRoot) : resolveRepoRoot();
  const packagedCandidate = options.packagedPath
    ? path.resolve(options.packagedPath)
    : resolvePackagedComponentRoot();
  const stagedCandidate = options.stagedPath ? path.resolve(options.stagedPath) : null;
  const treeCandidate = options.treePath
    ? path.resolve(options.treePath)
    : resolveTreeComponentRoot(repoRoot);

  let targetRoot = null;
  let sourceType = null;
  if (packagedCandidate) {
    sourceType = SOURCE_TYPES.PACKAGED;
    if (!fs.existsSync(packagedCandidate) || !fs.statSync(packagedCandidate).isDirectory()) {
      return unavailable({
        status: STATUS.MISSING,
        sourceType,
        reasonCode: 'packaged_components_missing',
        recoveryHint: 'reinstall_workbench',
        missingFiles: [...REQUIRED_BROWSER_FILES],
      });
    }
    targetRoot = packagedCandidate;
  } else if (stagedCandidate) {
    sourceType = SOURCE_TYPES.STAGED;
    if (!fs.existsSync(stagedCandidate) || !fs.statSync(stagedCandidate).isDirectory()) {
      return unavailable({
        status: STATUS.MISSING,
        sourceType,
        reasonCode: 'staged_components_missing',
        recoveryHint: 'rebuild_staged_components',
        missingFiles: [...REQUIRED_BROWSER_FILES],
      });
    }
    targetRoot = stagedCandidate;
  } else if (fs.existsSync(treeCandidate) && fs.statSync(treeCandidate).isDirectory()) {
    targetRoot = treeCandidate;
    sourceType = SOURCE_TYPES.TREE;
  } else {
    return unavailable({
      status: STATUS.MISSING,
      sourceType: SOURCE_TYPES.TREE,
      reasonCode: 'browser_tree_missing',
      recoveryHint: 'reinstall_workbench',
      missingFiles: [...REQUIRED_BROWSER_FILES],
    });
  }

  if (sourceType === SOURCE_TYPES.PACKAGED || sourceType === SOURCE_TYPES.STAGED) {
    const manifestPath = path.join(targetRoot, MANIFEST_NAME);
    if (!fs.existsSync(manifestPath)) {
      return unavailable({
        status: STATUS.INVALID_MANIFEST,
        sourceType,
        reasonCode: 'manifest_missing',
        recoveryHint: sourceType === SOURCE_TYPES.PACKAGED ? 'reinstall_workbench' : 'rebuild_staged_components',
        missingFiles: [MANIFEST_NAME],
        root: targetRoot,
      });
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      return unavailable({
        status: STATUS.INVALID_MANIFEST,
        sourceType,
        reasonCode: 'manifest_corrupt',
        recoveryHint: sourceType === SOURCE_TYPES.PACKAGED ? 'reinstall_workbench' : 'rebuild_staged_components',
        root: targetRoot,
      });
    }
    const manifestError = verifyManifest(targetRoot, manifest);
    if (manifestError) {
      return unavailable({
        status: STATUS.INVALID_MANIFEST,
        sourceType,
        reasonCode: manifestError,
        recoveryHint: sourceType === SOURCE_TYPES.PACKAGED ? 'reinstall_workbench' : 'rebuild_staged_components',
        root: targetRoot,
      });
    }
  }

  const missingBrowser = REQUIRED_BROWSER_FILES.filter(relative => !fs.existsSync(path.join(targetRoot, relative)));
  const browserAvailable = missingBrowser.length === 0;
  // Companion/wake-word runtime is retired; never reported as available.
  const companionAvailable = false;
  if (!browserAvailable) {
    return unavailable({
      status: STATUS.INCOMPLETE,
      sourceType,
      browserAvailable,
      companionAvailable,
      reasonCode: 'closure_incomplete',
      recoveryHint: sourceType === SOURCE_TYPES.PACKAGED ? 'reinstall_workbench' : 'stage_components_again',
      missingFiles: missingBrowser,
      root: targetRoot,
    });
  }

  return {
    ok: true,
    status: STATUS.READY,
    sourceType,
    browserAvailable: true,
    companionAvailable: false,
    reasonCode: 'components_ready',
    recoveryHint: 'none',
    missingFiles: [],
    root: targetRoot,
  };
}

function inspectComponents(options = {}) {
  try {
    return inspectComponentsUnchecked(options);
  } catch (error) {
    // An inspection execution failure (e.g. transient fs/permission error)
    // must not crash the host or the startup gate. It is reported honestly so
    // independently functional features (chat, canvas, control panel) remain
    // available while only the inspected component is unavailable.
    return unavailable({
      status: STATUS.INSPECTION_FAILED,
      sourceType: 'unknown',
      reasonCode: `inspection_failed:${String(error?.message || error).slice(0, 80)}`,
      recoveryHint: 'reinstall_workbench',
    });
  }
}

function componentSource(options = {}) {
  const component = options.component || 'all';
  if (!['all', 'browser', 'companion'].includes(component)) {
    throw new TypeError('component must be all, browser, or companion');
  }
  if (component === 'companion')
    throw Object.assign(new Error('desktop_companion_retired'), {code:'desktop_companion_retired',component});
  const inspection = inspectComponents(options);
  const available = component === 'browser'
    ? inspection.browserAvailable
    : component === 'companion'
      ? inspection.companionAvailable
      : inspection.ok;
  if (!available) {
    const error = new Error(`workbench_components_${inspection.status}: ${inspection.reasonCode}`);
    Object.assign(error, {
      code: `workbench_components_${inspection.status}`,
      component,
      reason: inspection.reasonCode,
      recoveryHint: inspection.recoveryHint,
      inspection: safeComponentDiagnostic(inspection),
    });
    throw error;
  }
  return {
    root: inspection.root,
    status: inspection.status,
    sourceType: inspection.sourceType,
    component,
    inspection: safeComponentDiagnostic(inspection),
    load: name => require(path.join(inspection.root, name)),
  };
}

function safeComponentDiagnostic(inspection) {
  if (!inspection) return null;
  return {
    ok: Boolean(inspection.ok),
    status: inspection.status || 'unknown',
    sourceType: inspection.sourceType || 'unknown',
    browserAvailable: Boolean(inspection.browserAvailable),
    companionAvailable: Boolean(inspection.companionAvailable),
    reasonCode: inspection.reasonCode || 'unknown',
    recoveryHint: inspection.recoveryHint || 'unknown',
    missingCount: Array.isArray(inspection.missingFiles) ? inspection.missingFiles.length : 0,
    missingFiles: Array.isArray(inspection.missingFiles) ? inspection.missingFiles.slice(0, 10) : [],
  };
}

module.exports = {
  MANIFEST_NAME,
  MANIFEST_SCHEMA_VERSION,
  STATUS,
  SOURCE_TYPES,
  REQUIRED_BROWSER_FILES,
  resolvePackagedComponentRoot,
  resolveTreeComponentRoot,
  inspectComponents,
  componentSource,
  safeComponentDiagnostic,
};
