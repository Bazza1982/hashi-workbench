import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { verifyCurrentChatPanel } from './deployment_chat_panel.mjs';

const optionNames = new Map([
  ['--url', 'url'],
  ['--expected-commit', 'expectedCommit'],
  ['--expected-branch', 'expectedBranch'],
  ['--expected-instance', 'expectedInstance'],
  ['--expected-connection', 'expectedConnection'],
  ['--output', 'output'],
  ['--artifacts-dir', 'artifactsDir'],
]);

function usage() {
  return [
    'Usage: npm run verify:deployment -- --url <deployed-url>',
    '  --expected-commit <40-char-git-commit> --expected-instance <instance-id>',
    '  [--expected-branch main] [--expected-connection <connection-id>]',
    '  [--output <receipt.json>] [--artifacts-dir <ignored-private-directory>]',
  ].join('\n');
}

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return { help: true };
  const options = { expectedBranch: 'main' };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const key = optionNames.get(name);
    if (!key) throw new Error(`Unknown option: ${name}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
    options[key] = value;
    index += 1;
  }
  for (const key of ['url', 'expectedCommit', 'expectedInstance']) {
    if (!options[key]) throw new Error(`Missing required option: ${key}`);
  }
  if (!/^[0-9a-f]{40}$/i.test(options.expectedCommit)) {
    throw new Error('--expected-commit must be a full 40-character Git commit.');
  }
  const url = new URL(options.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('--url must be an HTTP(S) URL without embedded credentials.');
  }
  url.pathname = url.pathname.replace(/\/*$/, '/');
  url.search = '';
  url.hash = '';
  return { ...options, url, expectedCommit: options.expectedCommit.toLowerCase() };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function get(url, type = 'json') {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 30_000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: abort.signal });
    check(response.status === 200, `${url.pathname} returned HTTP ${response.status}`);
    if (type === 'buffer') return Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') || '';
    check(contentType.includes('application/json'), `${url.pathname} did not return JSON`);
    return response.json();
  } finally {
    clearTimeout(deadline);
  }
}

function buildUrl(root, pathname) {
  return new URL(pathname.replace(/^\//, ''), root);
}

function isExpectedBrowserApiOutcome(failure) {
  return (failure.status === 401 && failure.error_code === 'not_authenticated'
      && failure.path.startsWith('/api/run-questions/'))
    || (failure.status === 403 && failure.error_code === 'call_auth_required'
      && failure.path === '/api/call/operation')
    || (failure.status === 409 && failure.error_code === 'call_target_unavailable'
      && failure.path === '/api/call/operation');
}

function diagnosticApiRoute(pathname) {
  if (pathname.startsWith('/api/run-questions/')) return '/api/run-questions/:sessionId';
  return pathname;
}

async function verifyAssetIdentity(root, manifest, loadedAssets) {
  const files = new Map(manifest.files.map(file => [file.path, file]));
  const verified = [];
  for (const pathname of loadedAssets) {
    const relative = pathname.replace(/^\//, '');
    const expected = files.get(relative);
    check(expected, `Loaded asset is absent from build identity: ${pathname}`);
    const content = await get(buildUrl(root, relative), 'buffer');
    check(content.byteLength === expected.bytes, `Loaded asset size differs: ${pathname}`);
    check(sha256(content) === expected.sha256, `Loaded asset hash differs: ${pathname}`);
    verified.push(pathname);
  }
  check(verified.some(asset => asset.endsWith('.js')), 'No built JavaScript asset was observed.');
  check(verified.some(asset => asset.endsWith('.css')), 'No built CSS asset was observed.');
  return verified;
}

async function inspectBrowser(browser, root, { label, omitRandomUuid, artifactsDir }) {
  const pageErrors = [];
  const consoleErrors = [];
  const essentialFailures = [];
  const apiFailures = [];
  const responseReads = [];
  const avatarRecords = new Map();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    serviceWorkers: 'block',
  });
  await context.addInitScript(({ omit }) => {
    try {
      localStorage.setItem('workbench-layout', 'telegram');
      localStorage.setItem('workbench-lang', 'en');
    } catch {
      // about:blank and blocked-storage documents are not the deployment page.
    }
    if (!omit) return;
    try {
      Object.defineProperty(globalThis.crypto, 'randomUUID', {
        value: undefined, configurable: true, enumerable: false, writable: false,
      });
    } catch {
      try {
        Object.defineProperty(globalThis.Crypto?.prototype, 'randomUUID', {
          value: undefined, configurable: true,
        });
      } catch {
        // The explicit assertion below reports a browser that cannot be shaped.
      }
    }
  }, { omit: omitRandomUuid });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', error => pageErrors.push(String(error?.message || error).slice(0, 500)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const location = message.location();
    let source = '';
    try {
      if (location?.url) source = ` @ ${new URL(location.url).pathname}`;
    } catch {
      source = location?.url ? ` @ ${location.url}` : '';
    }
    consoleErrors.push(`${message.text()}${source}`.slice(0, 500));
  });
  page.on('requestfailed', request => {
    if (['document', 'script', 'stylesheet'].includes(request.resourceType())) {
      essentialFailures.push(`${request.resourceType()}:${new URL(request.url()).pathname}`);
    }
  });
  page.on('response', response => {
    const responseUrl = new URL(response.url());
    const avatarMatch = responseUrl.origin === root.origin
      ? responseUrl.pathname.match(/^\/api\/agents\/([^/]+)\/avatar\/ensure$/)
      : null;
    if (avatarMatch && response.ok()) {
      responseReads.push(response.json().then(payload => {
        if (payload?.avatar) avatarRecords.set(decodeURIComponent(avatarMatch[1]), payload.avatar);
      }).catch(() => {}));
    }
    if (response.status() < 400) return;
    if (['document', 'script', 'stylesheet'].includes(response.request().resourceType())) {
      essentialFailures.push(`${response.status()}:${responseUrl.pathname}`);
    }
    if (responseUrl.origin !== root.origin || !responseUrl.pathname.startsWith('/api/')) return;
    responseReads.push(response.text().then(text => {
      let errorCode = '';
      try { errorCode = String(JSON.parse(text)?.error_code || ''); } catch { /* bounded diagnostic only */ }
      apiFailures.push({ status: response.status(), path: responseUrl.pathname, error_code: errorCode });
    }).catch(() => {
      apiFailures.push({ status: response.status(), path: responseUrl.pathname, error_code: '' });
    }));
  });

  try {
    await page.goto(root.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('.app[data-layout="wide"]').waitFor({ state: 'visible' });
    await page.locator('.telegram-layout').waitFor({ state: 'visible' });
    await verifyCurrentChatPanel(page);
    const randomUuidAvailable = await page.evaluate(() => typeof globalThis.crypto?.randomUUID === 'function');
    if (omitRandomUuid) check(!randomUuidAvailable, 'Compatibility scenario still exposes crypto.randomUUID.');
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!desktopOverflow, `${label} desktop page overflows horizontally.`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.app[data-layout="compact"]').waitFor({ state: 'visible' });
    await page.locator('.telegram-layout.mobile-chat-layout').waitFor({ state: 'visible' });
    const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!narrowOverflow, `${label} narrow page overflows horizontally.`);

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('.app[data-layout="compact"]').waitFor({ state: 'visible' });
    await page.locator('.telegram-layout.mobile-chat-layout').waitFor({ state: 'visible' });
    const refreshedOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    check(!refreshedOverflow, `${label} refreshed page overflows horizontally.`);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.app[data-layout="wide"]').waitFor({ state: 'visible' });
    await verifyCurrentChatPanel(page);
    await page.waitForTimeout(500);

    const avatarRows = await page.locator('.telegram-chat-item[data-agent-id]').evaluateAll(rows => (
      rows.map(row => String(row.dataset.agentId || '')).filter(Boolean)
    ));
    const avatarDeadline = Date.now() + 10_000;
    while (avatarRows.some(agentId => !avatarRecords.has(agentId)) && Date.now() < avatarDeadline) {
      await Promise.all([...responseReads]);
      await page.waitForTimeout(100);
    }
    await Promise.all([...responseReads]);
    const unresolvedAvatars = avatarRows.filter(agentId => !avatarRecords.has(agentId));
    check(unresolvedAvatars.length === 0,
      `${label} unresolved avatar records after 10s: ${unresolvedAvatars.join(', ')}`);
    const expectedAvatarImages = avatarRows
      .map(agentId => ({ agentId, mode: avatarRecords.get(agentId)?.mode }))
      .filter(entry => ['auto', 'system', 'custom'].includes(entry.mode));
    const avatarList = page.locator('#telegram-chat-list');
    await avatarList.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.waitForFunction(expected => expected.every(({ agentId }) => {
      const row = [...document.querySelectorAll('.telegram-chat-item[data-agent-id]')]
        .find(candidate => candidate.dataset.agentId === agentId);
      const image = row?.querySelector('.telegram-chat-avatar img');
      return Boolean(image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
    }), expectedAvatarImages, { timeout: 10_000 });

    if (artifactsDir) {
      fs.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: path.join(artifactsDir, `${label}.png`), fullPage: false });
    }
    await Promise.all(responseReads);
    const handledApiOutcomes = apiFailures.filter(isExpectedBrowserApiOutcome);
    const handledApiPaths = new Set(handledApiOutcomes.map(failure => failure.path));
    const unexpectedApiFailures = apiFailures.filter(failure => !isExpectedBrowserApiOutcome(failure));
    const unexpectedConsoleErrors = consoleErrors.filter(message => {
      if (!message.startsWith('Failed to load resource:')) return true;
      const sourcePath = message.match(/ @ (\/api\/\S+)$/)?.[1];
      return !sourcePath || !handledApiPaths.has(sourcePath);
    });
    check(pageErrors.length === 0, `${label} page errors: ${pageErrors.join(' | ')}`);
    check(unexpectedApiFailures.length === 0, `${label} unexpected API failures: ${JSON.stringify(unexpectedApiFailures)}`);
    check(unexpectedConsoleErrors.length === 0, `${label} console errors: ${unexpectedConsoleErrors.join(' | ')}`);
    check(essentialFailures.length === 0, `${label} essential resource failures: ${essentialFailures.join(' | ')}`);

    const loadedAssets = await page.evaluate(() => [...new Set(
      performance.getEntriesByType('resource')
        .map(entry => new URL(entry.name))
        .filter(url => url.origin === location.origin && /\.(?:js|css)$/.test(url.pathname))
        .map(url => url.pathname),
    )].sort());
    return {
      label,
      random_uuid_available: randomUuidAvailable,
      desktop_chat: true,
      narrow_layout: true,
      refresh: true,
      avatar_rows: avatarRows.length,
      avatar_images_loaded: expectedAvatarImages.length,
      page_errors: 0,
      console_errors: 0,
      essential_failures: 0,
      handled_api_outcomes: handledApiOutcomes.map(failure => ({
        status: failure.status,
        route: diagnosticApiRoute(failure.path),
        error_code: failure.error_code,
      })),
      loaded_assets: loadedAssets,
    };
  } finally {
    await context.close();
  }
}

function persistReceipt(output, receipt) {
  if (!output) return;
  const absolute = path.resolve(output);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    process.exit(0);
  }
} catch (error) {
  console.error(`${error.message}\n${usage()}`);
  process.exit(2);
}

let browser;
let receipt;
try {
  const config = await get(buildUrl(options.url, 'api/config'));
  const connectionState = await get(buildUrl(options.url, 'api/hashi/connections?probe=1'));
  const manifest = await get(buildUrl(options.url, 'workbench-build.json'));
  check(config.sourceCommit?.toLowerCase() === options.expectedCommit, 'Running server source commit differs from expected commit.');
  check(config.sourceBranch === options.expectedBranch, 'Running server source branch differs from expected branch.');
  check(manifest.schema_version === 1, 'Build identity schema is unsupported.');
  check(manifest.source_commit?.toLowerCase() === options.expectedCommit, 'Built UI commit differs from expected commit.');
  check(manifest.source_branch === options.expectedBranch, 'Built UI branch differs from expected branch.');
  check(manifest.source_dirty === false, 'Built UI came from a dirty working tree.');
  const indexHtml = await get(options.url, 'buffer');
  check(sha256(indexHtml) === manifest.index_sha256, 'Served index.html differs from the build identity.');

  const activeConnection = String(config.hashi?.active_connection || '');
  const authenticatedInstance = String(config.hashi?.authenticated_instance_id || '');
  check(config.bridgeMode === 'remote-gateway', 'Workbench is not using the authenticated Remote gateway.');
  check(activeConnection, 'Workbench has no active target connection.');
  if (options.expectedConnection) {
    check(activeConnection.toLowerCase() === options.expectedConnection.toLowerCase(), 'Active connection differs from expected connection.');
  }
  check(authenticatedInstance.toLowerCase() === options.expectedInstance.toLowerCase(), 'Authenticated instance differs from expected instance.');
  const active = config.hashi?.connections?.find(connection => connection.id === activeConnection);
  check(active, 'Active connection is absent from the connection registry.');
  check(connectionState.ok === true, 'Live connection probe did not complete successfully.');
  check(String(connectionState.active_connection || '') === activeConnection, 'Live connection probe targeted a different connection.');
  check(
    String(connectionState.authenticated_instance_id || '').toLowerCase() === options.expectedInstance.toLowerCase(),
    'Live connection probe authenticated a different instance.',
  );
  const activeProbe = connectionState.probes?.find(probe => probe.id === activeConnection);
  check(activeProbe, 'Active connection is absent from the live probe results.');
  check(activeProbe.online === true && activeProbe.status === 200, 'Active HASHI Remote is not online.');
  check(activeProbe.authenticated === true, 'Active Workbench gateway is not authenticated.');
  check(activeProbe.workbench_online === true, 'Target Workbench is not online.');
  const probedInstance = String(activeProbe.instance?.instance_id || '');
  check(probedInstance.toLowerCase() === options.expectedInstance.toLowerCase(), 'Live gateway identity differs from expected instance.');

  browser = await chromium.launch({ headless: true });
  const normal = await inspectBrowser(browser, options.url, {
    label: 'normal-browser', omitRandomUuid: false, artifactsDir: options.artifactsDir,
  });
  const lanHttp = await inspectBrowser(browser, options.url, {
    label: 'lan-http-no-randomuuid', omitRandomUuid: true, artifactsDir: options.artifactsDir,
  });
  const loadedAssets = [...new Set([...normal.loaded_assets, ...lanHttp.loaded_assets])].sort();
  const verifiedAssets = await verifyAssetIdentity(options.url, manifest, loadedAssets);
  receipt = {
    schema_version: 1,
    ok: true,
    checked_at: new Date().toISOString(),
    deployed_origin: options.url.origin,
    source_commit: config.sourceCommit,
    source_branch: config.sourceBranch,
    build_commit: manifest.source_commit,
    runtime_run_id: config.runtimeRunId,
    active_connection: activeConnection,
    authenticated_instance_id: authenticatedInstance,
    probed_instance_id: probedInstance,
    gateway_authenticated: activeProbe.authenticated,
    target_workbench_online: activeProbe.workbench_online,
    verified_assets: verifiedAssets,
    scenarios: [normal, lanHttp],
  };
} catch (error) {
  receipt = {
    schema_version: 1,
    ok: false,
    checked_at: new Date().toISOString(),
    deployed_origin: options.url.origin,
    error: String(error?.message || error).slice(0, 2000),
  };
  process.exitCode = 1;
} finally {
  await browser?.close();
  persistReceipt(options.output, receipt);
  console.log(JSON.stringify(receipt));
}
