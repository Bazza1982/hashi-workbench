import { test, expect } from '@playwright/test';
async function ready(page) { await page.goto('/'); await expect(page.getByRole('textbox')).toBeEnabled(); }
async function send(page, text) {
  await page.getByRole('textbox').fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.msg.assistant').last()).toContainText('Test fixture reply');
}
async function menu(page) { await page.getByRole('button', { name: 'Settings', exact: true }).click(); }
async function closeMenu(page) { if (await page.locator('.simple-menu').count()) await page.locator('.simple-menu-button').click(); }
function contrastRatio(foreground, background) {
  const channels = (value) => value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  const luminance = (value) => {
    const rgb = channels(value);
    if (!rgb || rgb.length !== 3) throw new Error(`Expected an RGB colour, received ${value}`);
    const [red, green, blue] = rgb.map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('isolated entry, initial GETs have no bootstrap, normal APIs unavailable', async ({ page }) => {
  const requests = []; page.on('request', r => requests.push(new URL(r.url()).pathname));
  await ready(page);
  expect(requests).not.toContain('/api/demo/bootstrap');
  expect(requests.filter(p => p.startsWith('/api/')).every(p => p.startsWith('/api/demo/'))).toBeTruthy();
  expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then(r => r.length))).toBe(0);
  for (const p of ['/api/agents', '/api/hashi/connections', '/api/admin/add-agent', '/.env']) {
    const status = await page.evaluate(p => fetch(p).then(r => r.status), p); expect(status).toBe(404);
  }
});
test('opening Settings leaves native controls closed until the user chooses one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page); await menu(page);
  await expect(page.locator('.simple-menu')).toBeFocused();
  await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).not.toBeFocused();
});
test('actual chat, original Simple palettes, multilingual menu and no transcript persistence', async ({ page, context }) => {
  await ready(page); await send(page, 'PRIVATE_BROWSER_MARKER');
  const cookies = await context.cookies(); const identity = cookies.find(c => c.name === '__Host-hashi-demo');
  expect(identity?.httpOnly).toBeTruthy(); expect(identity?.secure).toBeTruthy(); expect(identity?.sameSite).toBe('Lax');
  expect(await page.evaluate(() => document.cookie)).not.toContain('__Host-hashi-demo');
  await menu(page); await page.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption('cli');
  await expect(page.locator('.simple-mode')).toHaveClass(/simple-theme-cli/);
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja');
  await expect(page.getByRole('button', { name: '新しい会話', exact: true })).toBeVisible();
  const storage = await page.evaluate(async () => ({ local: { ...localStorage }, session: { ...sessionStorage }, db: await indexedDB.databases(), cache: await caches.keys() }));
  expect(JSON.stringify(storage)).not.toContain('PRIVATE_BROWSER_MARKER');
  expect(Object.keys(storage.local).every(k => k === 'hashi-demo-language' || k === 'hashi-demo-theme')).toBeTruthy();
  expect(storage.session).toEqual({}); expect(storage.db).toEqual([]); expect(storage.cache).toEqual([]);
});
test('all three Simple-derived themes keep a coherent desktop and mobile composition', async ({ page }) => {
  const expected = {
    bright: { bg: '#f6f9fb', accent: '#1699a3', send: '#ff5863' },
    dark: { bg: '#0c1823', accent: '#69c7d2', send: '#ff5c65' },
    cli: { bg: '#001b1d', accent: '#4cf0d8', send: '#4cf0d8' },
  };
  const inspect = () => page.evaluate(() => {
    const root = document.querySelector('.simple-mode');
    const transcript = document.querySelector('.demo-transcript').getBoundingClientRect();
    const composer = document.querySelector('.composer-field').getBoundingClientRect();
    const brand = document.querySelector('.demo-brand').getBoundingClientRect();
    const menu = document.querySelector('.simple-menu-button').getBoundingClientRect();
    const style = getComputedStyle(root);
    return {
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      transcript: { width: transcript.width, center: transcript.left + transcript.width / 2 },
      composer: { width: composer.width, center: composer.left + composer.width / 2 },
      brandRight: brand.right,
      menuLeft: menu.left,
      palette: {
        bg: style.getPropertyValue('--simple-bg').trim(),
        accent: style.getPropertyValue('--simple-accent').trim(),
        send: style.getPropertyValue('--simple-send').trim(),
      },
    };
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page);
  await send(page, 'THEME_LAYOUT_MARKER');
  await menu(page);
  const appearance = page.getByRole('combobox', { name: 'Appearance', exact: true });
  for (const theme of Object.keys(expected)) {
    await appearance.selectOption(theme);
    await expect(page.locator('.simple-mode')).toHaveClass(new RegExp(`simple-theme-${theme}`));
    const desktop = await inspect();
    expect(desktop.palette).toEqual(expected[theme]);
    expect(desktop.scrollWidth).toBeLessThanOrEqual(desktop.width);
    expect(desktop.transcript.width).toBeLessThanOrEqual(820);
    expect(desktop.composer.width).toBeLessThanOrEqual(760);
    expect(Math.abs(desktop.transcript.center - desktop.composer.center)).toBeLessThanOrEqual(1);
  }

  await closeMenu(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of Object.keys(expected)) {
    await menu(page);
    await page.getByRole('combobox', { name: 'Appearance', exact: true }).selectOption(theme);
    await closeMenu(page);
    const mobile = await inspect();
    expect(mobile.palette).toEqual(expected[theme]);
    expect(mobile.scrollWidth).toBeLessThanOrEqual(mobile.width);
    expect(mobile.transcript.width).toBeLessThanOrEqual(mobile.width);
    expect(mobile.composer.width).toBeLessThanOrEqual(mobile.width);
    expect(mobile.brandRight).toBeLessThanOrEqual(mobile.menuLeft);
  }
});
test('Simple menu native options remain opaque and readable in every palette', async ({ page }) => {
  await ready(page); await menu(page);
  const appearance = page.getByRole('combobox', { name: 'Appearance', exact: true });
  for (const theme of ['bright', 'dark', 'cli']) {
    await appearance.selectOption(theme);
    await expect(page.locator('.simple-mode')).toHaveClass(new RegExp(`simple-theme-${theme}`));
    const options = await appearance.locator('option').evaluateAll((nodes) => nodes.map((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, foreground: style.color };
    }));
    for (const option of options) {
      expect(option.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(contrastRatio(option.foreground, option.background)).toBeGreaterThanOrEqual(4.5);
    }
  }
});
test('multiple conversations remain separate and end clears the current browser', async ({ page }) => {
  await ready(page); await send(page, 'ONLY_CONVERSATION_A');
  const leaseA = await page.evaluate(() => fetch('/api/demo/me').then(r => r.json()));
  await menu(page); await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.locator('.msg')).toHaveCount(0); await send(page, 'ONLY_CONVERSATION_B');
  await expect(page.locator('.demo-transcript')).not.toContainText('ONLY_CONVERSATION_A');
  await menu(page); await page.getByRole('combobox', { name: 'Conversation', exact: true }).selectOption(leaseA.sessions[0].id);
  await expect(page.locator('.demo-transcript')).toContainText('ONLY_CONVERSATION_A');
  await expect(page.locator('.demo-transcript')).not.toContainText('ONLY_CONVERSATION_B');
  await menu(page); await page.getByRole('button', { name: 'End and clear demo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This temporary demo has ended.' })).toBeVisible();
  await expect(page.locator('.msg')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start a new experience', exact: true })).toBeVisible();
});
test('two same-IP browser contexts get different leases and cannot read one another', async ({ browser, baseURL }) => {
  const a = await browser.newContext({ baseURL, locale: 'en-US' }), b = await browser.newContext({ baseURL, locale: 'en-US' });
  try {
    const pa = await a.newPage(), pb = await b.newPage(); await ready(pa); await ready(pb);
    await send(pa, 'ISOLATED_A'); await send(pb, 'ISOLATED_B');
    const la = await pa.evaluate(() => fetch('/api/demo/me').then(r => r.json()));
    const lb = await pb.evaluate(() => fetch('/api/demo/me').then(r => r.json()));
    expect(la.agent.id).not.toBe(lb.agent.id);
    const status = await pa.evaluate(sid => fetch(`/api/demo/sessions/${sid}/snapshot`).then(r => r.status), lb.sessions[0].id);
    expect(status).toBe(404); await expect(pa.locator('.demo-transcript')).not.toContainText('ISOLATED_B');
  } finally { await a.close(); await b.close(); }
});
test('Markdown scripts, remote images and local URLs stay inert', async ({ page }) => {
  const requests = []; page.on('request', r => requests.push(r.url())); await ready(page);
  await page.getByRole('textbox').fill('security-test'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.chat-code-block')).toBeVisible();
  expect(await page.evaluate(() => window.HACKED)).toBeUndefined();
  expect(requests.some(url => url.includes('tracker') || url.includes('example.invalid'))).toBeFalsy();
  await expect(page.locator('.demo-transcript img')).toHaveCount(0);
  await expect(page.locator('.demo-transcript a[href^="javascript:"]')).toHaveCount(0);
});
test('IME Enter does not send, oversized text does not bootstrap, mobile layout has no horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 }); const posts = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(r.url()); }); await ready(page);
  const input = page.getByRole('textbox'); await input.fill('输入中');
  await input.dispatchEvent('compositionstart'); await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  await input.dispatchEvent('compositionend'); expect(posts).toHaveLength(0);
  await input.fill('🙂'.repeat(4001)); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Your message is too long.'); expect(posts).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});
test('Simple composer is aligned, grows with content, and sends image attachments through the Demo API', async ({ page }) => {
  const writes = []; page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.includes('/attachments') || url.pathname.endsWith('/runs')) writes.push(`${request.method()} ${url.pathname}`);
  });
  await ready(page);
  const input = page.getByRole('textbox'), attach = page.getByRole('button', { name: 'Add attachment', exact: true });
  const sendButton = page.getByRole('button', { name: 'Send', exact: true });
  const visual = await page.evaluate(() => {
    const root = getComputedStyle(document.querySelector('.demo-root'));
    return { background: root.backgroundColor, title: getComputedStyle(document.querySelector('.simple-empty-state h1')).color };
  });
  expect(visual.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(visual.title).not.toBe(visual.background);
  await page.evaluate(() => document.documentElement.style.setProperty('--demo-height', '2000px'));
  expect(Math.abs((await page.locator('.demo-root').boundingBox()).height - page.viewportSize().height)).toBeLessThan(2);
  const field = page.locator('.composer-field');
  const initial = await input.boundingBox(), fieldBox = await field.boundingBox();
  const attachBox = await attach.boundingBox(), sendBox = await sendButton.boundingBox();
  const sendIconBox = await sendButton.locator('svg').boundingBox();
  expect(Math.abs(initial.width - fieldBox.width)).toBeLessThan(2);
  expect(initial.x).toBeGreaterThanOrEqual(0);
  expect(initial.x + initial.width).toBeLessThanOrEqual(page.viewportSize().width);
  expect(Math.round(attachBox.width)).toBe(44); expect(Math.round(sendBox.width)).toBe(44);
  expect(Math.round(sendIconBox.width)).toBe(24); expect(Math.round(sendIconBox.height)).toBe(24);
  expect(Math.abs((attachBox.y + attachBox.height / 2) - (sendBox.y + sendBox.height / 2))).toBeLessThan(2);
  await input.fill('one\ntwo\nthree\nfour\nfive');
  expect((await input.boundingBox()).height).toBeGreaterThan(initial.height);
  await input.fill('');
  await page.locator('input[type="file"]').setInputFiles({ name: 'pixel.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
  await expect(page.locator('.attachment-chip')).toContainText('pixel.png');
  await expect(page.locator('.preview-grid img')).toHaveCount(1);
  await expect(sendButton).toBeEnabled(); await sendButton.click();
  await expect(page.locator('.msg.user .msg-attachment-name')).toHaveText('pixel.png');
  await expect(page.locator('.msg.user .msg-attachment-preview')).toHaveCount(1);
  await expect(page.locator('.msg.assistant').last()).toContainText('Test fixture reply');
  expect(writes.some(item => item.startsWith('POST ') && item.endsWith('/attachments'))).toBeTruthy();
  expect(writes.some(item => item.startsWith('PUT ') && item.endsWith('/content'))).toBeTruthy();
  expect(writes.some(item => item.startsWith('POST ') && item.endsWith('/commit'))).toBeTruthy();
  expect(writes.at(-1).endsWith('/runs')).toBeTruthy();
});
