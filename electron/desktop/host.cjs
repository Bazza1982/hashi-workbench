'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { componentSource, inspectComponents, safeComponentDiagnostic } = require('./component_source.cjs');
const policy = require('./policy.cjs');
const { BrowserWorker, validateWorkerConfig } = require('./worker.cjs');
const { workbenchDisplayText } = require('./branding.cjs');
const { clearDescriptor, descriptorPath, publishDescriptor: publishAgentDescriptor } = require('./browser_descriptor.cjs');
const { browserSnapshotState } = require('./browser_state.cjs');
const { installBlackboardEgressGuard } = require('./blackboard_egress.cjs');

const CHANNELS = [
  'workbench:desktop-state',
  'workbench:desktop-context',
  'workbench:desktop-browser',
  'workbench:desktop-preferences',
  'workbench:desktop-action',
];
const terminal = new Set(['completed', 'failed', 'stopped', 'cancelled', 'interrupted', 'rejected']);

const LABELS = {
  desktop: {
    en: 'Desktop', 'zh-CN': '桌面', 'zh-TW': '桌面', ja: 'デスクトップ',
  },
  browser: {
    en: 'Built-in browser', 'zh-CN': '内置浏览器', 'zh-TW': '內建瀏覽器', ja: '内蔵ブラウザー',
  },
  showWorkbench: {
    en: 'Show Workbench', 'zh-CN': '显示 Workbench', 'zh-TW': '顯示 Workbench', ja: 'Workbenchを表示',
  },
  companion: {
    en: 'Desktop companion', 'zh-CN': '桌宠', 'zh-TW': '桌寵', ja: 'デスクトップコンパニオン',
  },
  configureWorker: {
    en: 'Configure browser worker', 'zh-CN': '配置浏览器 Worker', 'zh-TW': '設定瀏覽器 Worker', ja: 'ブラウザーWorkerを設定',
  },
  copyDiagnostics: {
    en: 'Copy diagnostics', 'zh-CN': '复制诊断信息', 'zh-TW': '複製診斷資訊', ja: '診断情報をコピー',
  },
  openLogs: {
    en: 'Open logs', 'zh-CN': '打开日志', 'zh-TW': '開啟記錄', ja: 'ログを開く',
  },
  quit: {
    en: 'Quit', 'zh-CN': '退出', 'zh-TW': '結束', ja: '終了',
  },
  taskFinished: {
    en: 'Browser task finished', 'zh-CN': '浏览器任务已结束', 'zh-TW': '瀏覽器工作已結束', ja: 'ブラウザーのタスクが終了しました',
  },
  notificationTest: {
    en: 'Desktop notifications are working.', 'zh-CN': '桌面通知可以正常工作。',
    'zh-TW': '桌面通知可以正常運作。', ja: 'デスクトップ通知は正常に動作しています。',
  },
  selectPython: {
    en: 'Select native Python executable', 'zh-CN': '选择本机原生 Python 可执行文件', 'zh-TW': '選擇本機原生 Python 執行檔', ja: 'ネイティブPython実行ファイルを選択',
  },
  selectRoot: {
    en: 'Select HASHI source directory', 'zh-CN': '选择 HASHI 源码目录', 'zh-TW': '選擇 HASHI 原始碼目錄', ja: 'HASHIソースを選択',
  },
  selectHome: {
    en: 'Select HASHI instance directory containing agents.json', 'zh-CN': '选择包含 agents.json 的 HASHI 实例目录', 'zh-TW': '選擇包含 agents.json 的 HASHI 執行個體目錄', ja: 'agents.jsonのあるHASHIインスタンスを選択',
  },
};

async function requestDesktopApi({ fetchImpl = fetch, apiOrigin, ctx, route, options = {} }) {
  const response = await fetchImpl(`${apiOrigin}/api/simple${route}`, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
      ...policy.requestHeaders(ctx),
    },
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('workbench_response_invalid');
  }
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error_code || `workbench_http_${response.status}`);
  }
  return payload;
}

function installDesktopFeatures({
  electron, getMainWindow, appOrigin, apiOrigin, iconPath, logger = console, platform = process.platform,
}) {
  const { app, BrowserWindow, WebContentsView, ipcMain, session, dialog, Menu, Tray, Notification, clipboard, shell, screen } = electron;

  // The Blackboard sandbox runs adversarial HTML with scripts on. Chromium has
  // no directive that refuses a sandboxed frame navigating itself, so the
  // network stack is the only layer that can refuse the request before it
  // leaves: cancel everything originating inside that frame.
  // Whether the guard is really installed is reported to the page: a build that
  // cannot refuse the frame's requests must not render Agent documents at all.
  let blackboardEgressGuard = false;
  try {
    blackboardEgressGuard = Boolean(installBlackboardEgressGuard(session && session.defaultSession));
  } catch (error) {
    logger.log?.('[desktop] blackboard egress guard unavailable', error && error.message);
  }
  const stateDirectory = path.join(app.getPath('userData'), 'desktop');
  const bridgeDirectory = path.join(stateDirectory, 'browser-bridge');
  const descriptorFile = descriptorPath(bridgeDirectory);
  const settingsFile = path.join(stateDirectory, 'preferences.json');
  const positionFile = path.join(stateDirectory, 'companion-position.json');
  fs.mkdirSync(stateDirectory, { recursive: true });
  // An Agent must never trust a descriptor left behind by an earlier run: it
  // names a bridge this process does not own.
  const staleDescriptor = clearDescriptor(descriptorFile);
  if (staleDescriptor.cleared) logger.warn?.('desktop.browser.descriptor_cleared', { code: 'stale_descriptor' });

  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {}

  const initialInspection = inspectComponents();
  // Presence replaces the retired companion; an old saved toggle cannot revive it.
  const defaultCompanion = false;
  saved.companionEnabled = false;

  let preferences = policy.safePreferences(
    { keepRunning: true, companionEnabled: defaultCompanion, notifications: true },
    saved
  );

  let workerConfig = saved.worker || {
    python: process.env.HASHI_WORKBENCH_BROWSER_WORKER_PYTHON || '',
    root: process.env.HASHI_WORKBENCH_BROWSER_WORKER_ROOT || '',
    home: process.env.HASHI_WORKBENCH_BROWSER_WORKER_HOME || '',
  };

  let current = policy.context(),
    browser = null,
    browserState = { windowOpen: false, locked: null, tabCount: 0, agentControlActive: false, bridgeRunning: false },
    descriptorState = { published: false, enabled: false, reason: 'not_published' },
    sources = new Map(),
    companion = null,
    control = null,
    presence = null,
    tray = null,
    quitting = false,
    boundInstanceId = '',
    polling = false,
    handoffPoll = null;

  const bindings = new Map();
  const worker = new BrowserWorker({ logDirectory: path.join(stateDirectory, 'logs') });
  let originalExecute = null;
  const pendingAdmissions = new Map();
  const dictionaries = new Map();

  function loadSource(component) {
    if (!sources.has(component)) sources.set(component, componentSource({ component }));
    return sources.get(component);
  }

  function t(key, fallback = key) {
    try {
      const root = loadSource('browser').root;
      for (const lang of [current.language, 'en']) {
        try {
          if (!dictionaries.has(lang)) {
            dictionaries.set(lang, JSON.parse(fs.readFileSync(
              path.join(root, 'renderer', 'locales', lang + '.json'),
              'utf8'
            )));
          }
          const value = dictionaries.get(lang)?.[key];
          if (typeof value === 'string') return workbenchDisplayText(value);
        } catch {}
      }
    } catch {}
    return fallback;
  }

  function getI18nText(itemKey) {
    const table = LABELS[itemKey];
    if (!table) return itemKey;
    return table[current.language] || table.en;
  }

  function save() {
    const temporary = `${settingsFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ ...preferences, worker: workerConfig }, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, settingsFile);
  }

  function trusted(event) {
    const win = getMainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      return false;
    }
    try {
      return new URL(event.senderFrame.url).origin === appOrigin;
    } catch {
      return false;
    }
  }

  function show() {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function requestQuit({ relaunch = false } = {}) {
    quitting = true;
    if (relaunch) app.relaunch();
    app.quit();
  }

  async function request(ctx, route, options = {}) {
    return requestDesktopApi({ apiOrigin, ctx, route, options });
  }

  // Publishes the Agent bridge descriptor for the bound instance and records why
  // it could not be published, so the desktop reports the real bridge state
  // instead of guessing.
  function publishDescriptor() {
    if (!browser || !boundInstanceId) return descriptorState;
    const result = publishAgentDescriptor({ bridgeDirectory, instanceId: boundInstanceId });
    descriptorState = result.published
      ? { published: true, enabled: result.enabled, reason: 'published' }
      : { published: false, enabled: false, reason: result.reason };
    // A bridge that simply is not running yet is the normal case; anything else
    // (stale descriptor, unwritable directory) is worth a diagnostic line.
    if (!result.published && result.reason !== 'bridge_descriptor_absent') {
      logger.warn?.('desktop.browser.descriptor_unavailable', { code: result.reason });
    }
    return descriptorState;
  }

  // The Settings page stays on screen while the main process opens the browser,
  // unlocks it with the PIN or hands a tab to an Agent. Push the projection so a
  // person watching the page never reads a stale "not open".
  function broadcastState() {
    const win = getMainWindow();
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    win.webContents?.send?.('workbench:desktop-state-changed', snapshot());
  }

  async function openBrowser() {
    const inspection = inspectComponents();
    if (!inspection.browserAvailable) {
      return {
        ok: false,
        error_code: 'browser_components_unavailable',
        reason: inspection.reasonCode,
        recovery_hint: inspection.recoveryHint,
      };
    }

    if (!browser) {
      const vendor = loadSource('browser');
      browser = vendor.load('embedded_browser_controller.js').createEmbeddedBrowserController({
        BrowserWindow,
        WebContentsView,
        ipcMain,
        session,
        dialog,
        stateDirectory,
        bridgeDirectory,
        browserPage: path.join(vendor.root, 'renderer', 'browser', 'index.html'),
        browserPreload: path.join(vendor.root, 'browser_preload.js'),
        iconPath,
        debugRuntime: false,
        getLocale: () => current.language,
        text: (key) => t(key),
        isShellSender: trusted,
        onStateChange: (state) => {
          // The browser reports its real window, PIN lock, tab and takeover
          // state; the settings page must not invent any of it.
          //
          // The bridge starts and stops on its own (the first information
          // source is saved, the last one is removed) while none of those
          // fields change, so its live running flag is projected as well.
          const bridge = browser && browser.bridgeServer ? browser.bridgeServer.status() : null;
          const next = browserSnapshotState(state, bridge);
          // Only a real change is worth a pushed snapshot: the controller
          // republishes for many reasons (loading, URL, downloads).
          const changed = Object.keys(next).some((key) => next[key] !== browserState[key]);
          browserState = next;
          setImmediate(() => {
            publishDescriptor();
            if (changed) broadcastState();
          });
        },
        listHandoffAgents: async () => ({
          ok: true,
          agents: current.agent_id
            ? [{ name: current.agent_id, label: current.agent_label, online: Boolean(current.session_id), primary: true }]
            : [],
        }),
        dispatchHandoff: async (lease) => {
          const selected = { ...current };
          if (
            !selected.connection_id ||
            !selected.agent_id ||
            lease.agent_name !== selected.agent_id
          ) {
            throw new Error('browser_context_required');
          }
          const params = new URLSearchParams();
          if (selected.session_id) params.set('session_id', selected.session_id);
          if (Number.isSafeInteger(selected.context_generation)) {
            params.set('context_generation', String(selected.context_generation));
          }
          const query = params.toString() ? `?${params.toString()}` : '';
          const resolved = await request(selected, `/context/${encodeURIComponent(selected.agent_id)}${query}`);
          if (
            policy.key(selected) !== policy.key(current) ||
            (selected.session_id && resolved.session_id !== selected.session_id) ||
            (Number.isSafeInteger(selected.context_generation) && resolved.context_generation !== selected.context_generation)
          ) {
            throw new Error('browser_session_changed');
          }
          boundInstanceId = resolved.instance_id;
          publishDescriptor();
          await worker.start(workerConfig, descriptorFile, boundInstanceId);
          if (policy.key(selected) !== policy.key(current)) throw new Error('browser_context_changed');
          const binding = {
            ...selected,
            ...resolved,
            handoff_id: lease.id,
            tab_id: lease.tab_id,
            expires_at: Date.parse(lease.expires_at),
            request_id: null,
          };
          bindings.set(lease.id, binding);
          let settled;
          const admission = new Promise((resolve) => {
            settled = resolve;
          });
          pendingAdmissions.set(lease.id, admission);
          try {
            const accepted = await request(selected, '/browser/handoff', {
              method: 'POST',
              body: JSON.stringify({
                agent_id: selected.agent_id,
                session_id: selected.session_id,
                context_generation: resolved.context_generation,
                handoff_id: lease.id,
                tab_id: lease.tab_id,
                permission: lease.permission,
                task: lease.task,
              }),
            });
            Object.assign(binding, { request_id: accepted.request_id, run_id: accepted.run_id });
            startHandoffPolling();
            return accepted;
          } catch (error) {
            bindings.delete(lease.id);
            if (!bindings.size) stopHandoffPolling();
            throw error;
          } finally {
            settled();
            pendingAdmissions.delete(lease.id);
          }
        },
        logger,
      });

      originalExecute = browser.bridgeServer.execute;
      browser.bridgeServer.execute = async (action, args) => {
        if (action === 'workbench_health') {
          if (
            args?._browser_instance_id !== browser.bridgeServer.instanceId ||
            String(args.hashi_instance_id).toUpperCase() !== String(boundInstanceId).toUpperCase()
          ) {
            throw new Error('browser_binding_changed');
          }
          return JSON.stringify({ ok: true, hashi_instance_id: boundInstanceId, generation: browser.bridgeServer.instanceId });
        }
        const pending = pendingAdmissions.get(String(args?.handoff_id || ''));
        if (pending) await pending;
        policy.assertHandoff(bindings, action, args, browser.bridgeServer.instanceId);
        return originalExecute(action, args);
      };
    }
    const result = await browser.open();
    if (result?.ok === false) return result;
    // The window is open now; publish that immediately instead of waiting for
    // the controller's next state report.
    broadcastState();
    return { ok: true };
  }

  function configureCompanion() {
    // Legacy preference compatibility only. The shared browser has its own owner.
    return false;
  }

  function restoreSettingsFile(previousFile) {
    if (previousFile === null) {
      try { fs.unlinkSync(settingsFile); } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      return;
    }
    fs.writeFileSync(settingsFile, previousFile, { mode: 0o600 });
  }

  async function setPreferencesTransactional(incoming) {
    if (incoming.companionEnabled === true)
      throw Object.assign(new Error('desktop_companion_retired'), { code: 'desktop_companion_retired' });
    const previousPreferences = { ...preferences };
    const previousCompanion = companion;
    const previousFile = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile) : null;
    const next = policy.safePreferences(preferences, incoming);
    preferences = next;

    try {
      if (incoming.companionEnabled !== undefined) {
        if (next.companionEnabled) {
          const inspection = inspectComponents();
          if (!inspection.companionAvailable) {
            throw Object.assign(new Error('desktop_companion_unavailable'), {
              code: 'desktop_companion_unavailable',
              reason: inspection.reasonCode,
              recoveryHint: inspection.recoveryHint,
              inspection: safeComponentDiagnostic(inspection),
            });
          }
          configureCompanion();
        } else {
          control?.setPreferences(
            { ...control.snapshot().preferences, visible: false },
            { source: 'workbench' }
          );
          if (companion && !companion.isDestroyed()) companion.hide();
        }
      }

      save();
      updateTray();
      return snapshot();
    } catch (error) {
      if (companion && companion !== previousCompanion && !companion.isDestroyed()) {
        try { companion.destroy(); } catch {}
      }
      companion = previousCompanion && !previousCompanion.isDestroyed() ? previousCompanion : null;
      preferences = previousPreferences;
      if (control) {
        try {
          control.setPreferences(
            { ...control.snapshot().preferences, visible: previousPreferences.companionEnabled },
            { source: 'workbench-rollback' }
          );
        } catch {}
      }
      if (companion) {
        if (previousPreferences.companionEnabled) companion.showInactive();
        else companion.hide();
      }
      restoreSettingsFile(previousFile);
      updateTray();
      throw error;
    }
  }

  function updateTray() {
    const inspection = inspectComponents();

    const menu = [
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      {
        label: getI18nText('desktop'),
        submenu: [
          {
            label: getI18nText('browser'),
            enabled: inspection.browserAvailable,
            click: () => openBrowser().catch(report),
          },
          { label: getI18nText('showWorkbench'), click: show },
          { type: 'separator' },
          { label: getI18nText('configureWorker'), click: () => configureWorker().catch(report) },
          { label: getI18nText('copyDiagnostics'), click: () => action('copy-diagnostics').catch(report) },
          { label: getI18nText('openLogs'), click: () => action('open-logs').catch(report) },
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { label: getI18nText('quit'), click: () => requestQuit() },
        ],
      },
      { role: 'editMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));

    if (!tray) {
      tray = new Tray(iconPath);
      tray.setToolTip('HASHI Workbench');
      tray.on('double-click', show);
    }
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: getI18nText('showWorkbench'), click: show },
        {
          label: getI18nText('browser'),
          enabled: inspection.browserAvailable,
          click: () => openBrowser().catch(report),
        },
        { type: 'separator' },
        { label: getI18nText('quit'), click: () => requestQuit() },
      ])
    );
  }

  function report(error) {
    logger.warn?.('desktop.operation_failed', { code: String(error.code || error.message).slice(0, 120) });
    show();
  }

  function snapshot() {
    const inspection = inspectComponents();
    const workerValidation = validateWorkerConfig(workerConfig, { expectedInstanceId: boundInstanceId, checkPythonVersion: true });

    return {
      ok: true,
      runtimeClass: process.env.HASHI_WORKBENCH_RUNTIME_CLASS || (app.isPackaged ? 'packaged' : 'developer_source'),
      version: app.getVersion(),
      // Additive: Settings offers Windows-only features only where they exist.
      platform,
      sourceCommit: process.env.HASHI_WORKBENCH_SOURCE_COMMIT || 'development',
      sourceBranch: process.env.HASHI_WORKBENCH_SOURCE_BRANCH || '',
      runId: process.env.HASHI_WORKBENCH_RUN_ID || '',
      components: safeComponentDiagnostic(inspection),
      preferences: { ...preferences },
      browser: {
        available: inspection.browserAvailable,
        opened: browserState.windowOpen,
        loaded: Boolean(browser),
        // null until the controller reports: the page must not claim a PIN lock
        // state it has not been told about.
        locked: browser ? browserState.locked : null,
        tabCount: browserState.tabCount,
        agentControlConfigured: workerValidation.ok,
        agentControlActive: browserState.agentControlActive,
        bridgeRunning: browser ? browser.bridgeServer.status().running === true : false,
        descriptorPublished: descriptorState.published === true,
        reasonCode: inspection.browserAvailable ? 'ready' : inspection.reasonCode,
      },
      blackboard: {
        // Additive: the mode renders only where this is true (see
        // blackboardPolicy.sandboxEgressPolicy).
        sandboxEgressGuard: blackboardEgressGuard === true,
      },
      companion: {
        available: inspection.companionAvailable,
        opened: Boolean(companion && !companion.isDestroyed()),
        reasonCode: inspection.companionAvailable ? 'ready' : inspection.reasonCode,
      },
      worker: {
        ...worker.snapshot(),
        configured: workerValidation.ok,
        validationReason: workerValidation.reason,
      },
    };
  }

  async function configureWorker() {
    const win = getMainWindow();
    const pick = async (title, properties) => {
      const result = await dialog.showOpenDialog(win, { title, properties });
      return result.canceled ? null : result.filePaths[0];
    };
    const python = await pick(getI18nText('selectPython'), ['openFile']);
    if (!python) return { ok: true, cancelled: true };
    const root = await pick(getI18nText('selectRoot'), ['openDirectory']);
    if (!root) return { ok: true, cancelled: true };
    const home = await pick(getI18nText('selectHome'), ['openDirectory']);
    if (!home) return { ok: true, cancelled: true };

    const candidate = { python, root, home };
    // F128: saving a locally validated Worker configuration must not require a
    // live HASHI connection or a selected Assistant. The instance this desktop
    // already knows (or the last launch binding) still pins the configuration,
    // and BrowserWorker.launch re-validates it against the live instance.
    const expectedInstanceId = current.authenticated_instance_id || boundInstanceId;
    const validation = validateWorkerConfig(candidate, {
      expectedInstanceId,
      checkPythonVersion: true,
    });
    if (!validation.ok) {
      throw Object.assign(new Error(validation.reason), {
        code: validation.error_code,
        reason: validation.reason,
      });
    }

    worker.stop();
    const previousWorkerConfig = workerConfig;
    workerConfig = candidate;
    try {
      save();
    } catch (error) {
      workerConfig = previousWorkerConfig;
      throw error;
    }
    boundInstanceId = validation.instanceId;
    return { ok: true };
  }

  async function action(name) {
    const win = getMainWindow();
    if (name === 'configure-worker') return configureWorker();
    if (name === 'test-notification') {
      // An explicit test is still a notification: with the switch off, say so
      // rather than sending one the person did not ask for.
      if (!preferences.notifications) {
        throw Object.assign(new Error('desktop_notifications_disabled'), { code: 'desktop_notifications_disabled' });
      }
      if (typeof Notification?.isSupported !== 'function' || !Notification.isSupported()) {
        throw Object.assign(new Error('desktop_notification_unsupported'), { code: 'desktop_notification_unsupported' });
      }
      const notice = new Notification({ title: 'HASHI Workbench', body: getI18nText('notificationTest') });
      notice.on('click', show);
      notice.show();
      return { ok: true };
    }
    if (name === 'open-captions') {
      // Live Captions is a Windows feature; elsewhere the person is told that
      // instead of being sent to a settings page that does not exist.
      if (platform !== 'win32') {
        throw Object.assign(new Error('desktop_captions_unavailable'), {
          code: 'desktop_captions_unavailable', reason: platform,
        });
      }
      await shell.openExternal('ms-settings:easeofaccess-closedcaptioning');
      return { ok: true };
    }
    if (name === 'open-logs') {
      const directory = path.join(stateDirectory, 'logs');
      fs.mkdirSync(directory, { recursive: true });
      const error = await shell.openPath(directory);
      if (error) throw new Error('logs_open_failed');
    } else if (name === 'copy-diagnostics') {
      const snap = snapshot();
      const sanitizedDiagnostic = {
        version: snap.version,
        runtime_class: snap.runtimeClass,
        source_commit: snap.sourceCommit,
        components_status: snap.components.status,
        components_source: snap.components.sourceType,
        browser_available: snap.browser.available,
        browser_open: snap.browser.opened,
        companion_available: snap.companion.available,
        companion_visible: snap.preferences.companionEnabled,
        worker_configured: snap.worker.configured,
        worker_running: snap.worker.running,
        worker_error: snap.worker.error,
        recovery_hint: snap.components.recoveryHint,
        connection_status: current.connection_id ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString(),
      };
      clipboard.writeText(JSON.stringify(sanitizedDiagnostic, null, 2));
    } else if (name === 'reload-interface') {
      win.webContents.reload();
    } else if (name === 'reset-companion-position') {
      const inspection = inspectComponents();
      if (!inspection.companionAvailable) {
        throw Object.assign(new Error('desktop_companion_unavailable'), {
          code: 'desktop_companion_unavailable',
          reason: inspection.reasonCode,
          recoveryHint: inspection.recoveryHint,
          inspection: safeComponentDiagnostic(inspection),
        });
      }
      if (
        !preferences.companionEnabled
        || !companion
        || companion.isDestroyed()
      ) {
        throw Object.assign(new Error('companion_not_running'), {
          code: 'companion_not_running',
        });
      }
      if (fs.existsSync(positionFile)) fs.unlinkSync(positionFile);
      if (companion && !companion.isDestroyed()) {
        companion.destroy();
        companion = null;
        if (preferences.companionEnabled) configureCompanion();
      }
    } else if (name === 'restart-desktop') {
      app.relaunch();
      app.quit();
    } else if (name === 'quit') {
      app.quit();
    } else {
      throw new Error('desktop_action_unsupported');
    }
    return { ok: true };
  }

  const methods = {
    'workbench:desktop-state': snapshot,
    'workbench:desktop-context': (value) => {
      const next = policy.context(value);
      if (current.connection_id && policy.connectionKey(next) !== policy.connectionKey(current)) {
        bindings.clear();
        worker.stop();
        boundInstanceId = '';
        // The local browser remains open. Clearing the handoff bindings and
        // stopping the worker revoke the old Agent's access to its tabs, and the
        // published descriptor must stop naming the instance we just left.
        clearDescriptor(descriptorFile);
        descriptorState = { published: false, enabled: false, reason: 'unbound' };
      }
      current = next;
      control?.publishGuideEvent({ type: 'task_state', state: current.task_state });
      browser?.refreshLocale();
      updateTray();
      return { ok: true };
    },
    'workbench:desktop-browser': openBrowser,
    'workbench:desktop-preferences': setPreferencesTransactional,
    'workbench:desktop-action': action,
  };

  for (const channel of CHANNELS) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!trusted(event)) return { ok: false, error_code: 'desktop_sender_forbidden' };
      try {
        return await methods[channel](payload);
      } catch (error) {
        return {
          ok: false,
          error_code: String(error.code || error.message || 'desktop_operation_failed').slice(0, 180),
          reason_code: String(error.reason || error.inspection?.reasonCode || '').slice(0, 180) || undefined,
          recovery_hint: String(error.recoveryHint || error.inspection?.recoveryHint || '').slice(0, 180) || undefined,
          component_status: String(error.inspection?.status || '').slice(0, 80) || undefined,
        };
      }
    });
  }

  function keepResident(event, win, reason) {
    if (win !== getMainWindow() || quitting || !tray) return false;
    event.preventDefault();
    win.hide();
    if (preferences.companionEnabled) {
      try {
        configureCompanion();
      } catch (error) {
        logger.warn?.('desktop.companion_restore_failed', {
          code: String(error.code || error.message || 'desktop_companion_restore_failed').slice(0, 120),
        });
      }
    }
    logger.info?.('desktop.hidden_to_tray', { reason });
    return true;
  }

  const attach = (_event, win) => {
    win.on('close', (event) => {
      keepResident(event, win, 'close');
    });
    win.on('minimize', (event) => {
      keepResident(event, win, 'minimize');
    });
  };
  app.on('browser-window-created', attach);

  try {
    updateTray();
    if (preferences.companionEnabled) {
      try {
        configureCompanion();
      } catch (companionErr) {
        if (companion && !companion.isDestroyed()) {
          try { companion.destroy(); } catch {}
          companion = null;
        }
        if (control) {
          try {
            control.setPreferences(
              { ...control.snapshot().preferences, visible: false },
              { source: 'workbench-startup-failure' }
            );
          } catch {}
        }
        updateTray();
        report(companionErr);
      }
    }
  } catch (error) {
    report(error);
  }

  async function pollHandoffs() {
    if (polling || !bindings.size || quitting) return;
    polling = true;
    try {
      for (const [id, binding] of bindings) {
        if (!binding.run_id) continue;
        if (binding.expires_at <= Date.now()) {
          bindings.delete(id);
          continue;
        }
        try {
          const result = await request(
            binding,
            `/browser/runs/${encodeURIComponent(binding.session_id)}/${encodeURIComponent(binding.run_id)}`
          );
          const run = result.run || result;
          if (terminal.has(run.state)) {
            try {
              await originalExecute('handoff_complete', {
                tab_id: binding.tab_id,
                handoff_id: id,
                _audit: { agent_name: binding.agent_id },
              });
            } catch {}
            bindings.delete(id);
            control?.publishGuideEvent({ type: 'task_state', state: run.state === 'completed' ? 'completed' : 'error' });
            if (preferences.notifications && Notification.isSupported()) {
              const notice = new Notification({
                title: 'HASHI Workbench',
                body: getI18nText('taskFinished'),
              });
              notice.on('click', show);
              notice.show();
            }
          }
        } catch {
          // The task remains owned by HASHI. A temporary outage grants nothing.
        }
      }
    } finally {
      polling = false;
      if (!bindings.size) stopHandoffPolling();
    }
  }

  function startHandoffPolling() {
    if (handoffPoll || !bindings.size || quitting) return;
    handoffPoll = setInterval(pollHandoffs, 4000);
    handoffPoll.unref?.();
  }

  function stopHandoffPolling() {
    if (!handoffPoll) return;
    clearInterval(handoffPoll);
    handoffPoll = null;
  }

  return {
    getLanguage: () => current.language,
    isResident: () => !quitting && Boolean(tray),
    showExisting: () => {
      show();
      return Boolean(getMainWindow());
    },
    beforeQuit() {
      quitting = true;
      bindings.clear();
      stopHandoffPolling();
      worker.stop();
      tray?.destroy();
      tray = null;
      void browser?.dispose().catch(report);
      if (companion && !companion.isDestroyed()) companion.destroy();
      presence?.dispose();
      control?.dispose();
      if (control) ipcMain.removeHandler('workbench:getCharacterPack');
      for (const channel of CHANNELS) ipcMain.removeHandler(channel);
      app.removeListener('browser-window-created', attach);
      clearDescriptor(descriptorFile);
    },
  };
}

module.exports = { installDesktopFeatures, requestDesktopApi };
