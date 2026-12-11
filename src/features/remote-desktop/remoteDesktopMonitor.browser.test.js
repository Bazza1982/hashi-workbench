import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

let browser, server, address;
before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./remoteDesktopFullscreen.fixture.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  server = createServer((req, res) => {
    if (req.url === '/bundle.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); }
    else if (req.url === '/bundle.css') { res.setHeader('content-type', 'text/css'); res.end(css); }
    else {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<style>html,body{margin:0;height:100%}#root{display:flex;height:100vh}</style>' +
        '<link rel="stylesheet" href="/bundle.css"><div id="root"></div>' +
        '<script type="module" src="/bundle.js"></script>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
  const engine = process.env.HASHI_WORKBENCH_DESKTOP_TEST_BROWSER === 'webkit' ? webkit : chromium;
  browser = await engine.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
});

async function open(t, query = '') {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  t.after(() => page.close());
  await page.goto(address + '/?fourDisplays' + query);
  await page.locator('.vd-surface img').waitFor();
  return page;
}
const views = page => page.evaluate(() => window.desktopTest.calls.filter(call => call.operation === 'view'));
async function picker(page) {
  const toggle = page.locator('.vd-fullscreen-handle');
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('.vd-display-picker > summary').click();
  await page.locator('.vd-display-menu').waitFor({ state: 'visible' });
}

test('any monitor opens directly without intermediate view switches; the map keeps physical positions', async t => {
  const page = await open(t);
  const before = (await views(page)).length;
  await picker(page);
  assert.equal(await page.getByRole('button', { name: 'View display 3', exact: true }).count(), 1);
  await page.locator('.vd-display-thumbnail').first().waitFor();
  assert.equal((await views(page)).length, before, 'independent previews must not switch the main view');
  const left = await page.locator('[data-display-position="display-b"]').boundingBox();
  const main = await page.locator('[data-display-position="display-a"]').boundingBox();
  const above = await page.locator('[data-display-position="display-c"]').boundingBox();
  assert.ok(left.x < main.x && above.y < main.y);
  const previousPicture = await page.locator('.vd-surface img').getAttribute('src');
  await page.getByRole('button', { name: 'View display 3', exact: true }).click();
  await page.waitForFunction((previous) => {
    const summary = document.querySelector('.vd-display-picker > summary');
    const image = document.querySelector('.vd-surface img');
    return summary?.textContent.includes('Display 3')
      && image?.src !== previous && image?.naturalWidth > 0 && image.complete;
  }, previousPicture);
  const changes = (await views(page)).slice(before);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].options.display_id, 'display-c');
  assert.equal(await page.locator('.vd-display-picker').getAttribute('open'), null);
  assert.match(await page.locator('.vd-display-picker > summary').innerText(), /Display 3/);
});

test('previous and next wrap through all monitors and selection still supports multiple displays', async t => {
  const page = await open(t);
  assert.equal(await page.getByRole('button', { name: 'Next display', exact: true }).count(), 1);
  await picker(page);
  await page.getByRole('button', { name: 'View display 4', exact: true }).click();
  await page.getByRole('button', { name: 'Next display', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.at(-1)?.operation !== 'view' ||
    window.desktopTest.calls.at(-1)?.options.display_id === 'display-a');
  await page.waitForFunction(() => document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 1'));
  await page.getByRole('button', { name: 'Previous display', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 4'));
  await picker(page);
  const first = page.getByRole('checkbox', { name: /1 · 1920×1080 · Primary/ });
  await first.check();
  await page.waitForFunction(() => window.desktopTest.calls.some(c => c.operation === 'view' && c.options.display_ids?.join() === 'display-a,display-d'));
});

test('previews run only while the picker is open, stay bounded, and clear on close', async t => {
  const page = await open(t);
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), 0);
  await picker(page);
  assert.equal(await page.getByRole('button', { name: 'View display 1', exact: true }).count(), 1);
  await page.locator('.vd-display-thumbnail').first().waitFor();
  await page.waitForTimeout(2300);
  const requested = await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews'));
  assert.ok(requested.length >= 1 && requested.length <= 2);
  assert.ok(requested.every(c => c.options.display_ids.length <= 4));
  await page.locator('.vd-display-picker > summary').click();
  const closed = await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length);
  await page.waitForTimeout(2300);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), closed);
  assert.equal(await page.locator('.vd-display-thumbnail').count(), 0);
});

test('mobile uses an on-screen bottom sheet and closes before switching the main display', async t => {
  const page = await open(t, '&mobile');
  await page.setViewportSize({ width: 390, height: 844 });
  await picker(page);
  const dialog = page.getByRole('dialog', { name: 'Choose display', exact: true });
  assert.equal(await dialog.count(), 1);
  const box = await dialog.boundingBox();
  assert.ok(box.x >= 0 && box.width <= 390 && box.y >= 0 && Math.abs(box.y + box.height - 844) <= 2);
  await page.getByRole('button', { name: 'View display 4', exact: true }).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.waitForFunction(() => window.desktopTest.calls.some(c => c.operation === 'view' && c.options.display_id === 'display-d'));
});

test('late previews after closing are discarded and older workers keep direct screen selection', async t => {
  const page = await open(t, '&delayPreviews');
  await picker(page);
  assert.equal(await page.getByRole('button', { name: 'View display 2', exact: true }).count(), 1);
  await page.waitForFunction(() => Boolean(window.desktopTest.releasePreview));
  await page.locator('.vd-display-picker > summary').click();
  await page.evaluate(() => window.desktopTest.releasePreview());
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.vd-display-thumbnail').count(), 0);
  await page.goto(address + '/?fourDisplays&noPreviews');
  await page.locator('.vd-surface img').waitFor();
  await picker(page);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), 0);
  await page.getByRole('button', { name: 'View display 2', exact: true }).click();
  await page.waitForFunction(() => window.desktopTest.calls.some(c => c.operation === 'view' && c.options.display_id === 'display-b'));
});

test('inactive layouts and synthetic visibility changes stop preview reads and remove pictures', async t => {
  const page = await open(t);
  await picker(page);
  await page.locator('.vd-display-thumbnail').first().waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hidden = await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length);
  await page.waitForTimeout(2300);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), hidden);
  assert.equal(await page.locator('.vd-display-thumbnail').count(), 0);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('.vd-display-thumbnail').first().waitFor();
  await page.evaluate(() => window.desktopTest.setActive(false));
  await page.locator('.vd-mode').waitFor({state:'hidden'});
  const inactive = await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length);
  await page.waitForTimeout(2300);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), inactive);
});

test('a preview response from the previous connection cannot populate the new connection', async t => {
  const page = await open(t, '&delayPreviews');
  await picker(page);
  await page.waitForFunction(() => Boolean(window.desktopTest.releasePreview));
  await page.evaluate(() => {
    window.oldPreview = window.desktopTest.releasePreview;
    window.desktopTest.setConnection('HASHI2');
  });
  await page.waitForFunction(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length >= 2);
  await page.evaluate(() => window.oldPreview());
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.vd-display-thumbnail').count(), 0);
  await page.evaluate(() => window.desktopTest.releasePreview());
  await page.locator('.vd-display-thumbnail').first().waitFor();
});

test('a permission rejection stops preview retries without disconnecting the main desktop', async t => {
  const page = await open(t, '&previewDenied');
  await picker(page);
  await page.getByText('Previews could not be read. The desktop view is unchanged.',{exact:true}).waitFor();
  await page.waitForTimeout(2300);
  assert.equal(await page.evaluate(() => window.desktopTest.calls.filter(c => c.operation === 'previews').length), 1);
  assert.equal(await page.locator('.vd-surface img').isVisible(),true);
  assert.equal(await page.locator('.vd-error').count(),0);
});

test('the mobile sheet keeps the current desktop theme instead of the document default', async t => {
  const page = await open(t, '&mobile');
  await page.evaluate(() => {
    document.getElementById('root').style.setProperty('--ui-surface-panel','rgb(235, 242, 251)');
    document.getElementById('root').style.setProperty('--ui-text-primary','rgb(18, 25, 35)');
  });
  await picker(page);
  const theme = await page.getByRole('dialog').evaluate(element => ({
    background:getComputedStyle(element).backgroundColor,color:getComputedStyle(element).color,
  }));
  assert.equal(theme.background,'rgb(235, 242, 251)');
  assert.equal(theme.color,'rgb(18, 25, 35)');
});

test('the first view chooses the primary alone and a single display has no cycling buttons',async t=>{
  const page=await open(t);
  assert.equal((await views(page))[0].options.display_id,'display-a');
  assert.match(await page.locator('.vd-display-picker > summary').innerText(),/Display 1/);
  await page.goto(address);await page.locator('.vd-surface img').waitFor();
  assert.equal(await page.getByRole('button',{name:'Previous display',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Next display',exact:true}).count(),0);
});

test('aliases and confirmed single-screen preference survive reload and stay isolated from another connection',async t=>{
  const page=await open(t);
  await picker(page);await page.getByRole('button',{name:'Rename display 2',exact:true}).click();
  await page.getByRole('textbox',{name:'Name for display 2',exact:true}).fill('Browser');
  await page.getByRole('button',{name:'Save name',exact:true}).click();
  await page.getByRole('button',{name:'View display 2',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Browser')&&!document.querySelector('.vd-view-pending'));
  await page.reload();await page.locator('.vd-surface img').waitFor();
  assert.match(await page.locator('.vd-display-picker > summary').innerText(),/Display 2.*Browser/);
  assert.equal((await views(page))[0].options.display_id,'display-b');
  await page.evaluate(()=>window.desktopTest.setConnection('HASHI2'));
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 1')&&!document.querySelector('.vd-view-pending'));
  assert.equal((await page.locator('.vd-display-picker > summary').innerText()).includes('Browser'),false);
});

test('three rapid next requests end on the last intent and do not label the pending request as current',async t=>{
  const page=await open(t,'&delaySwitch');
  await page.getByRole('button',{name:'Next display',exact:true}).click();
  await page.waitForFunction(()=>Boolean(window.desktopTest.releaseSwitch));
  await page.getByRole('button',{name:'Next display',exact:true}).click();
  await page.getByRole('button',{name:'Next display',exact:true}).click();
  assert.match(await page.locator('.vd-display-picker > summary').innerText(),/Display 1/);
  assert.match(await page.locator('.vd-view-pending').innerText(),/Display 4/);
  assert.equal((await views(page)).length,2);
  await page.evaluate(()=>window.desktopTest.releaseSwitch());
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 4')&&!document.querySelector('.vd-view-pending'));
  assert.deepEqual((await views(page)).map(call=>call.options.display_id),['display-a','display-b','display-d']);
  const seq=(await views(page)).map(call=>call.options.sequence);
  assert.ok(seq[0]<seq[1]&&seq[1]<seq[2]);
});

test('lost switch acknowledgement reads the actual picture once without replaying the switch',async t=>{
  const page=await open(t,'&unknownSwitch');
  await picker(page);await page.getByRole('button',{name:'View display 2',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 2')&&!document.querySelector('.vd-view-pending'));
  await page.locator('.vd-surface img').waitFor();
  await page.locator('.vd-view-error').waitFor();
  assert.equal((await views(page)).filter(call=>call.options.display_id==='display-b').length,1);
});

test('primary changes retain physical screen numbers and unplugging the current screen shows the available one',async t=>{
  const page=await open(t);
  await page.evaluate(()=>window.desktopTest.setDisplays([...window.desktopTest.displays].map(row=>({...row,primary:row.id==='display-d'})).reverse()));
  await picker(page);
  await page.getByRole('checkbox',{name:/4 · 1080×1920 · Primary/}).waitFor();
  assert.match(await page.locator('.vd-display-picker > summary').innerText(),/Display 1/);
  await page.getByRole('button',{name:'View display 2',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 2')&&!document.querySelector('.vd-view-pending'));
  await page.evaluate(()=>window.desktopTest.setDisplays(window.desktopTest.displays.filter(row=>row.id!=='display-b')));
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 1'));
  await page.locator('.vd-view-error').waitFor();
});

for(const pageOnly of [false,true]) test(`picker keys stay local and Escape closes the chooser in ${pageOnly?'page':'native'} fullscreen`,async t=>{
  const page=await open(t,pageOnly?'&noFullscreen':'');
  const before=await page.evaluate(()=>window.desktopTest.calls.length);
  await picker(page);
  await page.locator('.vd-display-picker > summary').focus();
  await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.vd-display-picker summary')?.textContent.includes('Display 2')&&!document.querySelector('.vd-view-pending'));
  const inputs=await page.evaluate(start=>window.desktopTest.calls.slice(start).filter(c=>c.operation==='input').map(c=>c.event.kind),before);
  assert.equal(inputs.some(kind=>['down','key_down','text'].includes(kind)),false);
  await page.getByRole('button',{name:'Fullscreen',exact:true}).click();
  await page.locator('.vd-session.is-immersive').waitFor();
  await page.locator('.vd-fullscreen-handle').click();await picker(page);
  await page.getByRole('button',{name:'View display 2',exact:true}).focus();
  await page.evaluate(()=>{
    window.pickerKeyEvents=[];
    for(const type of ['keydown','keyup','fullscreenchange']) document.addEventListener(type,event=>window.pickerKeyEvents.push({type,key:event.key,target:event.target?.className,prevented:event.defaultPrevented}),true);
  });
  await page.keyboard.press('Escape');
  try { await page.waitForFunction(()=>!document.querySelector('.vd-display-picker')?.open,{},{timeout:3000}); }
  catch(error) {
    t.diagnostic(JSON.stringify(await page.evaluate(()=>({events:window.pickerKeyEvents,focus:document.activeElement?.className,native:!!document.fullscreenElement,picker:document.querySelector('.vd-display-picker')?.outerHTML.slice(0,900),immersive:!!document.querySelector('.vd-session.is-immersive')}))));
    throw error;
  }
  assert.equal(await page.locator('.vd-display-picker').getAttribute('open'),null);
  const hadKeyDown=await page.evaluate(()=>window.pickerKeyEvents.some(event=>event.type==='keydown'));
  if(pageOnly || hadKeyDown) assert.equal(await page.locator('.vd-session.is-immersive').count(),1);
  else await page.locator('.vd-session:not(.is-immersive)').waitFor();
  const escapeInputs=await page.evaluate(()=>window.desktopTest.calls.filter(call=>call.operation==='input'&&call.event.key==='Escape'));
  assert.deepEqual(escapeInputs,[]);
});

test('a locked-state label does not suppress available pictures or direct selection',async t=>{
  const page=await open(t,'&locked');
  await picker(page);
  await page.locator('.vd-display-thumbnail').first().waitFor();
  assert.ok(await page.evaluate(()=>window.desktopTest.calls.some(c=>c.operation==='previews')));
  assert.equal(await page.locator('.vd-surface img').isVisible(),true);
  assert.equal(await page.getByRole('button',{name:'View display 3',exact:true}).isEnabled(),true);
});

test('typing a local display alias never forwards those key codes into the remote desktop',async t=>{
  const page=await open(t);
  await page.waitForFunction(()=>document.querySelector('.vd-stage')?.dataset.controlling==='true');
  await page.locator('.vd-surface').focus();
  await picker(page);await page.getByRole('button',{name:'Rename display 2',exact:true}).click();
  const start=await page.evaluate(()=>window.desktopTest.calls.length);
  await page.getByRole('textbox',{name:'Name for display 2',exact:true}).pressSequentially('Browser');
  const keys=await page.evaluate(start=>window.desktopTest.calls.slice(start).filter(call=>call.operation==='input'&&call.event.key),start);
  assert.deepEqual(keys,[]);
});

test('browser storage failure explains the real cause and leaves the previous alias unchanged',async t=>{
  const page=await open(t);
  await page.evaluate(()=>{
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key.endsWith(':aliases'))throw new DOMException('quota','QuotaExceededError');
      return write.call(this,key,value);
    };
  });
  await picker(page);await page.getByRole('button',{name:'Rename display 2',exact:true}).click();
  await page.getByRole('textbox',{name:'Name for display 2',exact:true}).fill('Browser');
  await page.getByRole('button',{name:'Save name',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Browser storage is full. The name was not saved.'}).waitFor();
  assert.equal((await page.locator('.vd-display-picker > summary').innerText()).includes('Browser'),false);
});

test('moving from remote input to local controls releases held remote keys without forwarding local typing',async t=>{
  const page=await open(t);
  await page.waitForFunction(()=>document.querySelector('.vd-stage')?.dataset.controlling==='true');
  await page.locator('.vd-surface').focus();
  const start=await page.evaluate(()=>window.desktopTest.calls.length);
  await page.keyboard.down('Control');
  await picker(page);await page.keyboard.up('Control');
  await page.getByRole('button',{name:'Rename display 1',exact:true}).click();
  await page.getByRole('textbox',{name:'Name for display 1',exact:true}).pressSequentially('Local');
  const events=await page.evaluate(start=>window.desktopTest.calls.slice(start).filter(call=>call.operation==='input').map(call=>call.event),start);
  assert.ok(events.some(event=>event.kind==='key_down'&&event.key==='ControlLeft'));
  assert.ok(events.some(event=>event.kind==='reset'),'leaving the remote surface must release its held keys');
  assert.equal(events.some(event=>event.key&&event.key!=='ControlLeft'),false);
});

test('the display menu flips above and stays inside the viewport when the dock sits bottom-right', async t => {
  const page = await open(t);
  await picker(page);
  const menu = await page.locator('.vd-display-menu').boundingBox();
  const summary = await page.locator('.vd-display-picker > summary').boundingBox();
  assert.ok(menu.x >= 0 && menu.y >= 0, `menu must stay on screen, got ${JSON.stringify(menu)}`);
  assert.ok(menu.x + menu.width <= 1440, 'menu must not overflow the right edge');
  assert.ok(menu.y + menu.height <= 1000, 'menu must not overflow the bottom edge');
  assert.ok(menu.y + menu.height <= summary.y, 'menu should open above the summary when there is no room below');
  assert.equal(await page.getByRole('checkbox').count() >= 1, true);
});
