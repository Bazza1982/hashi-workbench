import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from '@playwright/test';

const bundled = await build({
  entryPoints:[fileURLToPath(new URL('./fixtures/mobileRecovery.jsx',import.meta.url))],
  bundle:true,write:false,outdir:'bundle',format:'esm',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'},
});
const js=bundled.outputFiles.find(file=>file.path.endsWith('.js')).contents;
const css=bundled.outputFiles.find(file=>file.path.endsWith('.css')).contents;
const server=http.createServer((req,res)=>{
  if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}
  else if(req.url==='/bundle.css'){res.setHeader('Content-Type','text/css');res.end(css);}
  else if(req.url.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,commands:[],events:[]}));}
  else{res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
test.after(()=>new Promise(resolve=>server.close(resolve)));
const address='http://127.0.0.1:'+server.address().port;
async function open(t,engine){
  const browser=await engine.launch({headless:true});t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  t.after(()=>context.close());const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
    // Browser rotation/keyboard geometry may settle after its last resize.
    // Keep actual rendering and media queries; control only that delayed input.
    const viewport=new EventTarget();Object.assign(viewport,{height:844,offsetTop:0,scale:1});
    Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
    window.setViewportGeometry=(next,emit=true)=>{
      Object.assign(viewport,next);
      if(emit)viewport.dispatchEvent(new Event('resize'));
    };
  });
  await page.goto(address+'/#wb/chats/orientation-fixture');
  await page.locator('.composer-field textarea').waitFor();
  return page;
}
for(const [name,engine] of [['chromium',chromium],['webkit',webkit]])test(
  name+': rotation keeps the native mobile layout and a keyboard never rewrites it',async t=>{
    const page=await open(t,engine);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const composer=page.locator('.composer-field textarea');
    const draft='Keep this unsent draft 🌙';
    await composer.fill(draft);
    for(let i=0;i<2;i++){
      await page.evaluate(()=>window.setViewportGeometry({height:390,offsetTop:85}));
      await page.setViewportSize({width:844,height:390});
      await page.waitForFunction(()=>window.recoveryFixture.layout==='compact');
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(()=>window.dispatchEvent(new Event('orientationchange')));
      await page.waitForTimeout(90);
      await page.evaluate(()=>window.setViewportGeometry({height:844,offsetTop:0},false));
      await page.waitForTimeout(450);
      const layout=await page.locator('.app').evaluate(root=>{
        const r=root.getBoundingClientRect();return {top:r.top,height:r.height};
      });
      assert.ok(Math.abs(layout.top)<1,'no retained top gap after rotation');
      assert.ok(Math.abs(layout.height-844)<1,'portrait height must be remeasured after settling');
      assert.equal(await composer.inputValue(),draft,'rotation preserves real controlled input');
      assert.equal(new URL(page.url()).hash,'#wb/chats/orientation-fixture');
    }
    // A native iOS keyboard shrinks only the visual viewport. The container keeps
    // its CSS height instead of being re-measured from script, and the draft stays.
    await page.evaluate(()=>window.setViewportGeometry({height:490,offsetTop:40}));
    await page.waitForTimeout(450);
    assert.ok(Math.abs(await page.locator('.app').evaluate(n=>n.getBoundingClientRect().height)-844)<1,
      'a keyboard-sized visual viewport never resizes the container');
    assert.equal(await page.locator('.app').evaluate(n=>n.style.getPropertyValue('--mobile-viewport-height')),'',
      'the container height is never written from script');
    assert.equal(await composer.inputValue(),draft,'opening the keyboard preserves the draft');
    await composer.blur();
    await page.waitForTimeout(90);
    await page.evaluate(()=>window.setViewportGeometry({height:844,offsetTop:0},false));
    await page.waitForTimeout(450);
    assert.ok(Math.abs(await page.locator('.app').evaluate(n=>n.getBoundingClientRect().height)-844)<1);
    assert.equal(await composer.inputValue(),draft,'keyboard closing preserves the draft');
    const typography=await page.evaluate(()=>({
      adjustment:getComputedStyle(document.documentElement).getPropertyValue('-webkit-text-size-adjust')
        || getComputedStyle(document.documentElement).getPropertyValue('text-size-adjust'),
      adjustmentSupported:CSS.supports('-webkit-text-size-adjust','100%') || CSS.supports('text-size-adjust','100%'),
      inputFont:getComputedStyle(document.querySelector('.composer-field textarea')).fontSize,
    }));
    if (typography.adjustmentSupported) assert.equal(typography.adjustment,'100%','rotation does not enable automatic text inflation');
    assert.equal(typography.inputFont,'16px');
    await page.evaluate(()=>window.setViewportGeometry({scale:1.5,height:400,offsetTop:100}));
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.app').evaluate(n=>n.style.getPropertyValue('--mobile-viewport-height')),'',
      'pinch zoom remains controlled by the browser');
    assert.deepEqual(errors,[]);
  });

test('reboot banners stay absent while canonical Agent messages remain in the real chat',async t=>{
  const page=await open(t,chromium);
  for(const status of ['running','completed','failed','unknown']){
    await page.evaluate(status=>window.recoveryFixture.setOperation({
      operation_id:'no-banner',source_agent:'orientation-fixture',mode:'cold',status,
      terminal:status==='completed'||status==='failed',connection_restored:status==='completed',
      start_message:{message_id:'canonical-notice-0',session_id:'session-layout',text:'开始完整系统重启。'},
    }),status);
    await page.waitForTimeout(30);
    assert.equal(await page.locator('.reboot-progress-banner,.chat-reboot-notice,[data-reboot-chat-notice]').count(),0);
    const texts=await page.locator('.msg-content').allTextContents();
    assert.deepEqual(texts,['开始完整系统重启。','重启已经完成。']);
  }
  assert.deepEqual(await page.evaluate(()=>window.recoveryFixture.painted),[],
    'removing a banner never fabricates a presentation acknowledgement');
});
