import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = `
import React, { useEffect, useState, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AttachmentViewer } from './src/features/chat-panel/AttachmentViewer.jsx';
import { retainedConversationIds } from './src/features/chat-mode/retainedConversationPolicy.js';
import { useMobileWorkbench } from './src/features/mobile-workbench/useMobileWorkbench.js';
import { useAdaptiveWorkbenchNavigation } from './src/features/mobile-workbench/useAdaptiveWorkbenchNavigation.js';
import { useChatSearch } from './src/features/chat-search/useChatSearch.js';
const all = ['1','2','3','4','5','6','7'];
const attachments = [{message_id:'fixture-message',attachment_id:'one',modality:'image',
  mime_type:'image/svg+xml',filename:'one.svg',caption:'Fixture image'}];
function Panel({id, active}) {
  const [open, setOpen] = useState(false);
  return <div hidden={!active} data-panel={id}>
    <button id={'open-'+id} onClick={()=>setOpen(true)}>Open {id}</button>
    {open && <AttachmentViewer agentId={'fixture-'+id} attachments={attachments}
      onClose={()=>setOpen(false)}/>}
  </div>;
}
function App() {
  const [active,setActive] = useState('1');
  const [previous,setPrevious] = useState([]);
  const [connection,setConnection] = useState('a');
  const [mounted,setMounted] = useState(true);
  const [clicks,setClicks] = useState(0);
  const ids = retainedConversationIds(previous,active,all);
  useEffect(()=>setPrevious(ids),[JSON.stringify(ids)]);
  return <main>
    <button id="background" onClick={()=>setClicks(x=>x+1)}>Background {clicks}</button>
    <button id="unmount" onClick={()=>setMounted(false)}>Unmount</button>
    <button id="connection" onClick={()=>setConnection(x=>x==='a'?'b':'a')}>Switch</button>
    {all.map(id=><button key={id} id={'select-'+id} onClick={()=>setActive(id)}>Select {id}</button>)}
    {mounted && ids.map(id=><Panel key={connection+':'+id} id={id} active={id===active}/>)}
  </main>;
}
function RouteApp() {
  const { adaptive, route, navigate } = useMobileWorkbench();
  const [telegramActiveId, setTelegramActiveId] = useState('1');
  const [layout, setLayout] = useState('telegram');
  const { presentedAgentId, openChat } = useAdaptiveWorkbenchNavigation({
    adaptive, route, navigate, layout, setLayout, telegramActiveId, setTelegramActiveId,
  });
  const search = useChatSearch({connectionId:'fixture', activeAgentId:presentedAgentId,
    mobile:adaptive, visible:true, onReturnCurrent:()=>{}});
  const [previous, setPrevious] = useState([]);
  const ids = retainedConversationIds(previous, presentedAgentId, all);
  useEffect(() => setPrevious(ids), [JSON.stringify(ids)]);
  return <main>
    <output id="selected-agent">{presentedAgentId}</output>
    <output id="search-state">{search.state.open ? 'open' : 'closed'}</output>
    <button id="search-open" onClick={() => search.open(presentedAgentId)}>Search</button>
    <button id="route-replace" onClick={() => navigate({tab:'chats',agentId:'2'},{replace:true})}>Replace route</button>
    <nav style={{position:'fixed',right:0,top:0,width:40,display:'flex',flexDirection:'column'}}>
      {all.map(id => <button key={id} id={'route-'+id} onClick={() => openChat(id)}>Agent {id}</button>)}
    </nav>
    {ids.map(id => <Panel key={id} id={id} active={id === presentedAgentId}/>)}
  </main>;
}
const root=createRoot(document.getElementById('root'));
const app = location.search.includes('route=1') ? <RouteApp/> : <App/>;
root.render(location.search.includes('strict=1') ? <StrictMode>{app}</StrictMode> : app);
`;
const bundle = await build({
  stdin: { contents: entry, loader: 'jsx', resolveDir: root },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"development"' },
});
const css = (await Promise.all([
  'src/design-system/tokens.generated.css',
  'src/design-system/components.generated.css',
  'src/design-system/patterns/chat-panel.css',
].map(name => readFile(path.join(root, name), 'utf8')))).join('\n');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="300"><rect width="500" height="300" fill="blue"/></svg>';
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/bundle.js') { res.writeHead(200, {'content-type':'text/javascript'}); return res.end(bundle.outputFiles[0].contents); }
  if (url.pathname === '/style.css') { res.writeHead(200, {'content-type':'text/css'}); return res.end(css); }
  if (url.pathname.startsWith('/api/transcript/')) { res.writeHead(200, {'content-type':'image/svg+xml'}); return res.end(svg); }
  res.writeHead(200, {'content-type':'text/html'});
  res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ headless: true });
test.after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); });

async function pageFor(t, { mobile = false, strict = false } = {}) {
  const context = await browser.newContext(mobile
    ? { viewport:{width:390,height:844},isMobile:true,hasTouch:true }
    : { viewport:{width:1280,height:800} });
  t.after(async () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(origin+'/home'+(strict?'?strict=1':''));
  await page.evaluate(() => history.pushState({route:'workbench'}, '', '/workbench'+location.search));
  await page.locator('#open-1').click();
  await page.locator('.msg-image-viewer').waitFor();
  return page;
}
async function expectHistoryClean(page) {
  await page.waitForFunction(() => !history.state?.workbenchImageViewer, null, {timeout:2000});
  assert.equal(new URL(page.url()).pathname, '/workbench');
  await page.goBack();
  await page.waitForURL(url => url.pathname === '/home', {timeout:2000});
}
test('normal close returns to the conversation and the next Back goes to the previous page', async t => {
  const page=await pageFor(t);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expectHistoryClean(page);
});
test('mobile browser Back closes the viewer and preserves the next Back', async t => {
  const page=await pageFor(t,{mobile:true});
  await page.goBack();
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  await expectHistoryClean(page);
});
test('forced unmount removes its temporary browser history entry', async t => {
  const page=await pageFor(t);
  await page.evaluate(() => document.querySelector('#unmount').click());
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  await expectHistoryClean(page);
});
test('connection switch removes the old panel viewer history entry', async t => {
  const page=await pageFor(t);
  await page.evaluate(() => document.querySelector('#connection').click());
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  await expectHistoryClean(page);
});
test('evicting a retained panel removes its viewer history entry', async t => {
  const page=await pageFor(t);
  await page.getByRole('button',{name:'Pin window'}).click();
  for (let i=2;i<=7;i++) {
    await page.locator('#select-'+i).click();
    await page.locator('[data-panel="'+i+'"]').waitFor({state:'visible'});
  }
  assert.equal(await page.locator('[data-panel="1"]').count(),0);
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  await expectHistoryClean(page);
});
test('StrictMode effect replay leaves just one viewer entry', async t => {
  const page=await pageFor(t,{strict:true});
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expectHistoryClean(page);
});
test('Back closes only the top pinned viewer and keeps the earlier viewer', async t => {
  const page=await pageFor(t);
  await page.getByRole('button',{name:'Pin window'}).click();
  await page.locator('#select-2').click();
  await page.locator('#open-2').click();
  assert.equal(await page.locator('.msg-image-viewer').count(),2);
  await page.goBack();
  await page.waitForFunction(() => document.querySelectorAll('.msg-image-viewer').length === 1);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expectHistoryClean(page);
});
test('evicting an older viewer skips its stale entry after the newer viewer closes', async t => {
  const page=await pageFor(t);
  await page.getByRole('button',{name:'Pin window'}).click();
  await page.locator('#select-2').click();
  await page.locator('#open-2').click();
  await page.locator('.msg-image-viewer').last().getByRole('button',{name:'Pin window'}).click();
  for (let i=3;i<=7;i++) {
    await page.locator('#select-'+i).click();
    await page.locator('[data-panel="'+i+'"]').waitFor({state:'visible'});
  }
  assert.equal(await page.locator('[data-panel="1"]').count(),0);
  assert.equal(await page.locator('.msg-image-viewer').count(),1);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expectHistoryClean(page);
});
test('record current unpinned keyboard focus and pinned background interaction', async t => {
  const page=await pageFor(t);
  const escaped = { Tab: false, 'Shift+Tab': false };
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i=0;i<15;i++) {
      await page.keyboard.press(key);
      escaped[key] ||= await page.evaluate(() => !document.querySelector('.msg-image-viewer')?.contains(document.activeElement));
    }
  }
  t.diagnostic('Unpinned focus reaches background: '+JSON.stringify(escaped));
  await page.getByRole('button',{name:'Pin window'}).click();
  await page.locator('#background').click();
  assert.equal(await page.locator('#background').innerText(),'Background 1');
  assert.equal(await page.locator('.msg-image-viewer').count(),1);
});

async function routePageFor(t, { strict = false } = {}) {
  const context = await browser.newContext({ viewport: {width: 900, height: 800} });
  t.after(async () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(origin+'/workbench?route=1'+(strict ? '&strict=1' : '')+'#wb/chats/1');
  await page.evaluate(() => history.replaceState({...history.state, fixture: 'preserved'}, ''));
  await page.locator('#open-1').click();
  await page.getByRole('button', {name: 'Pin window'}).click();
  await page.locator('#route-2').click();
  await page.locator('#selected-agent').getByText('2').waitFor();
  return page;
}

test('Workbench route entries do not inherit a pinned image marker', async t => {
  const page = await routePageFor(t);
  assert.equal(await page.evaluate(() => history.state?.workbenchImageViewer), undefined);
  assert.equal(await page.evaluate(() => history.state?.fixture), 'preserved');
  await page.getByRole('button', {name: 'Close', exact: true}).click();
  await page.locator('.msg-image-viewer').waitFor({state: 'detached'});
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
  assert.equal(new URL(page.url()).hash, '#wb/chats/2');
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#wb/chats/1' && !history.state?.workbenchImageViewer);
  assert.equal(await page.locator('#selected-agent').innerText(), '1');
  await page.goForward();
  await page.waitForFunction(() => location.hash === '#wb/chats/2');
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
});

test('retired viewer entries are skipped in the direction of navigation', async t => {
  const page = await routePageFor(t);
  // Isolate traversal behavior from the separate marker-copying bug.
  await page.evaluate(() => {
    const state = {...history.state};
    delete state.workbenchImageViewer;
    history.replaceState(state, '');
  });
  await page.getByRole('button', {name: 'Close', exact: true}).click();
  await page.locator('.msg-image-viewer').waitFor({state: 'detached'});
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#wb/chats/1' && !history.state?.workbenchImageViewer);
  await page.goForward();
  await page.waitForFunction(() => location.hash === '#wb/chats/2');
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
});

test('pinned viewer close does not navigate away from chat search', async t => {
  const context = await browser.newContext({viewport:{width:900,height:800}});
  t.after(async () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(origin+'/workbench?route=1#wb/chats/1');
  await page.locator('#open-1').click();
  await page.getByRole('button',{name:'Pin window'}).click();
  await page.locator('#search-open').click();
  await page.locator('#search-state').getByText('open').waitFor();
  assert.equal(await page.evaluate(() => history.state?.workbenchImageViewer), undefined);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  assert.equal(await page.locator('#search-state').innerText(), 'open');
  await page.goBack();
  await page.locator('#search-state').getByText('closed').waitFor();
  await page.waitForFunction(() => !history.state?.workbenchImageViewer);
  await page.goForward();
  await page.locator('#search-state').getByText('open').waitFor();
});

test('replacing a Workbench route also removes the image marker', async t => {
  const context = await browser.newContext({viewport:{width:900,height:800}});
  t.after(async () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(origin+'/workbench?route=1#wb/chats/1');
  await page.locator('#open-1').click();
  await page.getByRole('button',{name:'Pin window'}).click();
  await page.locator('#route-replace').click();
  await page.locator('#selected-agent').getByText('2').waitFor();
  assert.equal(await page.evaluate(() => history.state?.workbenchImageViewer), undefined);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
  await page.goBack();
  await page.locator('#selected-agent').getByText('1').waitFor();
  await page.goForward();
  await page.locator('#selected-agent').getByText('2').waitFor();
});

test('pinned viewer remains open across route Back and Forward until traversed before it', async t => {
  const page = await routePageFor(t);
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#wb/chats/1');
  assert.equal(await page.locator('.msg-image-viewer').count(), 1);
  await page.goForward();
  await page.waitForFunction(() => location.hash === '#wb/chats/2');
  assert.equal(await page.locator('.msg-image-viewer').count(), 1);
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#wb/chats/1' && history.state?.workbenchImageViewer);
  await page.goBack();
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  assert.equal(await page.locator('#selected-agent').innerText(), '1');
});

test('multiple retired pinned viewers do not block route Back or Forward', async t => {
  const page = await routePageFor(t);
  // The fixture places this button behind the pinned window.
  await page.evaluate(() => document.querySelector('#open-2').click());
  await page.locator('.msg-image-viewer').last().getByRole('button',{name:'Pin window'}).click();
  await page.locator('#route-3').click();
  await page.locator('#selected-agent').getByText('3').waitFor();
  await page.evaluate(() => document.querySelector('.msg-image-viewer .msg-image-viewer-close').click());
  await page.locator('.msg-image-viewer').last().getByRole('button',{name:'Close',exact:true}).click();
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  assert.equal(await page.locator('#selected-agent').innerText(), '3');
  for (const id of ['2','1']) {
    await page.goBack();
    await page.waitForFunction(id => location.hash === '#wb/chats/'+id && !history.state?.workbenchImageViewer, id);
    await page.locator('#selected-agent').getByText(id).waitFor();
  }
  for (const id of ['2','3']) {
    await page.goForward();
    await page.waitForFunction(id => location.hash === '#wb/chats/'+id && !history.state?.workbenchImageViewer, id);
    await page.locator('#selected-agent').getByText(id).waitFor();
  }
});

test('evicted pinned panel does not block route Back and Forward', async t => {
  const page = await routePageFor(t);
  for (let id=3; id<=7; id++) {
    await page.locator('#route-'+id).click();
    await page.locator('#selected-agent').getByText(String(id)).waitFor();
  }
  assert.equal(await page.locator('[data-panel="1"]').count(), 0);
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  for (const id of ['6','5','4','3','2','1']) {
    await page.goBack();
    await page.waitForFunction(id => location.hash === '#wb/chats/'+id && !history.state?.workbenchImageViewer, id);
    await page.locator('#selected-agent').getByText(id).waitFor();
  }
  for (const id of ['2','3','4','5','6','7']) {
    await page.goForward();
    await page.waitForFunction(id => location.hash === '#wb/chats/'+id && !history.state?.workbenchImageViewer, id);
    await page.locator('#selected-agent').getByText(id).waitFor();
  }
});

test('StrictMode keeps actual route history navigable', async t => {
  const page = await routePageFor(t, {strict:true});
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#wb/chats/1' && !history.state?.workbenchImageViewer);
  await page.goForward();
  await page.waitForFunction(() => location.hash === '#wb/chats/2');
});

test('mobile Back closes the viewer before changing the real Workbench route', async t => {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  t.after(async () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(origin+'/workbench?route=1#wb/chats/1');
  await page.locator('#route-2').click();
  await page.locator('#selected-agent').getByText('2').waitFor();
  await page.locator('#open-2').click();
  await page.goBack();
  await page.locator('.msg-image-viewer').waitFor({state:'detached'});
  assert.equal(await page.locator('#selected-agent').innerText(), '2');
  await page.goBack();
  await page.locator('#selected-agent').getByText('1').waitFor();
});
