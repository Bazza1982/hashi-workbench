import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ChatTranscript } from './src/features/chat-panel/AgentPanel.jsx';
import { getChatMessageText } from './src/features/chat-panel/chatMessageText.js';
const scope={sessionId:'fixture-session',contextGeneration:1,requestId:'fixture-request',runId:'fixture-run'};
const older=Array.from({length:70},(_,i)=>({role:'assistant',content:'Earlier message '+i,
  messageRef:'older-'+i,timestamp:'2026-10-28T12:'+String(i%60).padStart(2,'0')+':00Z'}));
const final={...scope,role:'assistant',content:'Completed answer',source:'frontend-feed:final',
  canonical:true,kind:'final',messageRef:'feed-final',timestamp:'2026-10-28T14:16:32.015Z'};
const input={...scope,role:'user',content:'Original request',source:'telegram',canonical:false,
  messageRef:'run:fixture-run:user',timestamp:'2026-10-28T14:16:32.316Z'};
function App(){
  const [messages,setMessages]=useState([...older,final,input]);
  const [streamChunk,setStreamChunk]=useState(0);
  window.appendStreamChunk=()=>flushSync(()=>setStreamChunk(chunk=>chunk+1));
  const visibleMessages=streamChunk ? [...messages, {
    role:'assistant', messageRef:'streaming-reply', timestamp:'2026-10-28T14:18:00Z',
    content:'Streaming reply'+' continuing'.repeat(streamChunk*140),
  }] : messages;
  window.applyCanonical=()=>setMessages([...older,
    {...input,canonical:true,sourceSequence:2051,timestamp:'2026-10-28T13:40:54.000Z',createdAt:'2026-10-28T13:40:54.000Z'},
    {...final,source:'codex-cli',messageRef:'run:fixture-run:assistant',identityAliases:['feed-final'],
      sourceSequence:2075,timestamp:'2026-10-28T14:16:31.000Z'},
    {role:'assistant',content:'A new message',messageRef:'new-message',timestamp:'2026-10-28T14:17:00Z'}]);
  return <ChatTranscript agentId="fixture" sessionId="fixture-session" contextGeneration={1}
    displayName="Fixture" messages={visibleMessages} isTyping={streamChunk>0}
    ui={{...getChatMessageText('en'),chatMessageLocale:'en',chatToday:'Today',
      chatYesterday:'Yesterday',chatTimeUnknown:'Unknown',chatTranscriptLabel:'Conversation',you:'You'}}/>;
}
createRoot(document.getElementById('root')).render(<App/>);
`;
const bundle = await build({
  stdin: { contents: entry, loader: 'jsx', resolveDir: root },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  loader: { '.css': 'empty' },
});
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/bundle.js') { res.writeHead(200, {'content-type':'text/javascript'}); return res.end(bundle.outputFiles[0].contents); }
  if (url.pathname.startsWith('/api/')) { res.writeHead(200, {'content-type':'application/json'}); return res.end('{"ok":true}'); }
  res.writeHead(200, {'content-type':'text/html'});
  return res.end('<!doctype html><html><head><style>body{margin:0}.panel{height:600px;display:flex;flex-direction:column}.chat-transcript{height:500px}.chat{height:400px;overflow:auto}.msg{min-height:65px}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({headless:true});
test.after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); });

test('a small wheel movement leaves follow mode before a live update', async t => {
  const context = await browser.newContext({viewport:{width:1280,height:800}});
  t.after(async () => context.close());
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  const chat = page.locator('.chat');
  const bottomGap = () => chat.evaluate(element => element.scrollHeight-element.clientHeight-element.scrollTop);
  await chat.waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector('.chat');
    return element && element.scrollHeight > 1000
      && element.scrollHeight-element.clientHeight-element.scrollTop <= 2;
  });
  await chat.hover();
  await page.mouse.wheel(0, -32);
  await page.waitForFunction(() => {
    const element = document.querySelector('.chat');
    return element.scrollHeight-element.clientHeight-element.scrollTop > 2;
  });
  assert.ok(await bottomGap() < 80, 'the gesture stays inside the old follow threshold');
  await page.locator('.chat-jump-to-latest').waitFor({timeout:3000});
  await page.evaluate(() => window.applyCanonical());
  assert.equal(await page.locator('[data-message-key="new-message"]').count(), 0);
  assert.ok(await bottomGap() > 2, 'the reader remains above the bottom');
  await page.mouse.wheel(0, 500);
  await page.locator('[data-message-key="new-message"]').waitFor();
  assert.ok(await bottomGap() <= 2);
});

test('a short touch pan keeps the reading position through a live update', async t => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  t.after(async () => context.close());
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  const chat = page.locator('.chat');
  await chat.waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector('.chat');
    return element && element.scrollHeight > 1000
      && element.scrollHeight-element.clientHeight-element.scrollTop <= 2;
  });
  const cdp = await context.newCDPSession(page);
  const box = await chat.boundingBox();
  const x = Math.round(box.x + 100), y = Math.round(box.y + 100);
  await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x,y:y+38}]});
  await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x,y:y+55}]});
  await page.locator('.chat-jump-to-latest').waitFor({timeout:3000});
  await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await page.evaluate(() => window.applyCanonical());
  await page.getByText('Original request').waitFor();
  assert.equal(await page.locator('[data-message-key="new-message"]').count(), 0);
  await page.locator('.chat-jump-to-latest').waitFor();
});

for (const fromBackground of [false,true]) {
  const phase = fromBackground ? 'after returning to the foreground' : 'in the foreground';
  test(`touch can leave the live edge during a continuously growing reply ${phase}`, async t => {
    const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    t.after(async () => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto('http://127.0.0.1:'+server.address().port);
    const chat = page.locator('.chat');
    const scrolledToLatest = () => page.waitForFunction(() => {
      const element = document.querySelector('.chat');
      return element && element.scrollHeight > 1000
        && element.scrollHeight-element.clientHeight-element.scrollTop <= 2;
    });
    await scrolledToLatest();
    await page.evaluate(() => window.appendStreamChunk());
    await scrolledToLatest();
    const cdp = await context.newCDPSession(page);
    if (fromBackground) {
      await cdp.send('Page.setWebLifecycleState', {state:'frozen'});
      await cdp.send('Page.setWebLifecycleState', {state:'active'});
      await page.setViewportSize({width:390,height:780});
      await chat.evaluate(element => { element.style.height = '360px'; });
      await scrolledToLatest();
    }
    await chat.evaluate(element => {
      window.streamMoves = [];
      // Reproduce a reply chunk landing between the touch event and native scrolling.
      element.addEventListener('touchmove', () => {
        const before = element.scrollTop;
        window.appendStreamChunk();
        window.streamMoves.push(element.scrollTop-before);
      }, {passive:true});
    });
    const box = await chat.boundingBox();
    const x = Math.round(box.x+100), y = Math.round(box.y+100);
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]});
    for (const delta of [25,45,65,85]) {
      await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x,y:y+delta}]});
    }
    const writes = await page.evaluate(() => window.streamMoves);
    assert.ok(writes.length >= 2, 'several reply chunks arrived during the pan');
    assert.ok(writes.every(delta => delta <= 2), 'reply chunks did not push the reader back down');
    const jump = page.locator('.chat-jump-to-latest');
    await jump.waitFor({timeout:3000});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
    const readingShift = await chat.evaluate(element => {
      const before = element.scrollTop;
      for (let index=0;index<5;index++) window.appendStreamChunk();
      return Math.abs(element.scrollTop-before);
    });
    assert.ok(readingShift <= 2, 'continued output kept the same reading position');
    assert.ok(await chat.evaluate(element => element.scrollHeight-element.clientHeight-element.scrollTop > 2));
    await jump.click();
    await scrolledToLatest();
    await jump.waitFor({state:'hidden'});
    await page.evaluate(() => window.appendStreamChunk());
    await scrolledToLatest();
  });
}

test('canonical correction fixes a frozen conversation while retaining its reading anchor', async t => {
  const context = await browser.newContext({viewport:{width:1280,height:800}});
  t.after(async () => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  const chat = page.locator('.chat');
  await chat.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.msg[data-message-key]').length > 60);
  await chat.hover();
  await page.mouse.wheel(0, -900);
  await page.locator('.chat-jump-to-latest').waitFor({timeout:3000});
  const anchor = await chat.evaluate(element => {
    const top=element.getBoundingClientRect().top;
    const row=[...element.querySelectorAll('[data-message-key]')].find(item=>item.getBoundingClientRect().bottom>top+1);
    return {key:row?.dataset.messageKey, offset:row?.getBoundingClientRect().top-top};
  });
  assert.ok(anchor.key);
  await page.evaluate(() => window.applyCanonical());
  await page.waitForFunction(() => {
    const rows=[...document.querySelectorAll('.msg[data-message-key]')];
    const input=rows.findIndex(row=>row.dataset.messageKey==='run:fixture-run:user');
    const final=rows.findIndex(row=>row.dataset.messageKey==='run:fixture-run:assistant');
    return input>=0 && final>=0 && input<final
      && rows[input].querySelector('time')?.dateTime==='2026-10-28T13:40:54.000Z';
  }, undefined, {timeout:5000});
  assert.equal(await page.locator('[data-message-key="new-message"]').count(),0,
    'new live messages do not enter the frozen window');
  const after = await chat.evaluate((element,key) => {
    const row=[...element.querySelectorAll('[data-message-key]')].find(item=>item.dataset.messageKey===key);
    return row?.getBoundingClientRect().top-element.getBoundingClientRect().top;
  },anchor.key);
  assert.ok(Number.isFinite(after));
  assert.ok(Math.abs(after-anchor.offset)<3, 'the same reading anchor stays at its visual offset');
  assert.deepEqual(errors,[]);
});
