import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { workbenchConfigAgent } from '../server/agents.js';
import { encodeModelChoice } from '../src/features/chat-panel/modelCataloguePolicy.js';

const a = 'openai-compatible', b = 'openai-compatible-api';
const client = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPanel } from './src/features/chat-panel/AgentPanel.jsx';
import { applyRuntimeSelection, runtimeConfigurationFromAgent } from './src/features/workbench-runtime/runtimeSelectionPolicy.js';
import { WORKBENCH_UI_TEXT } from './src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from './src/features/chat-mode/chatExperienceText.js';

async function configAgent() {
  return (await (await fetch('/api/config')).json()).agents[0];
}
const agent = await configAgent();
const onRunCommand = (_, __, { runtimeSelection }) => applyRuntimeSelection({
  target: runtimeSelection, isCurrent: () => true,
  readConfiguration: async () => runtimeConfigurationFromAgent(await configAgent()),
  executeCommand: command => fetch('/fixture/command', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command }),
  }),
});
createRoot(document.querySelector('#root')).render(
  <AgentPanel hubManaged={location.hash === '#hub'} agent={agent} state={{messages:[]}} ui={{...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en')}}
    language="en" backendCatalogue={{}} commands={['model','effort']} onRunCommand={onRunCommand}/>,
);
`;

test('Chromium renders and applies projected Provider IDs through the real AgentPanel', async t => {
  const { outputFiles } = await build({ stdin: { contents: client, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic', logLevel: 'silent',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env.BASE_URL': '"/"' } });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  await t.test('Hub gateway with a named provider has one selected, usable model after reload', async () => {
    const model = 'hashi-deepseek-flash';
    const agent = workbenchConfigAgent({
      id: 'tutor', name: 'tutor', type: 'flex', activeBackend: 'her-v3', online: true,
      provider: a, model, allowed_backends: [{ engine: 'her-v3', provider: a }],
      backend_catalogue: { ok: true, backends: { 'her-v3': { available: true, providers: {
        'hub-gateway': { available: true, engine: a, label: 'OpenAI-compatible', models: [model] },
      } } } },
    });
    const page = await browser.newPage();
    try {
      await page.route('http://workbench.test/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html',
          body: '<div id="root"></div><script type="module" src="/bundle.js"></script>' });
        if (path === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: outputFiles[0].text });
        return route.fulfill({ json: path === '/api/config' ? { agents: [agent] } : { ok: true } });
      });
      await page.goto('http://workbench.test/#hub');
      for (let visit = 0; visit < 2; visit++) {
        if (visit) await page.reload();
        const picker = page.getByRole('combobox', { name: 'Model', exact: true });
        const options = await picker.evaluate(select => Array.from(select.options,
          item => [item.text, item.value, item.selected, item.disabled]), null, { timeout: 6000 });
        assert.deepEqual(options, [['DeepSeek Flash', encodeModelChoice('her-v3', model, 'hub-gateway'), true, false]]);
      }
    } finally { await page.close(); }
  });
  for (const [name, from, to, stale, disabled, legacy] of [
    ['forward switch', a, b, false, false, false],
    ['reverse switch', b, a, false, false, false],
    ['forward stale readback', a, b, true, false, false],
    ['reverse stale readback', b, a, true, false, false],
    ['switch away from a disabled explicit Provider', b, a, false, true, false],
    ['switch away from a disabled legacy Provider', b, a, false, true, true],
  ]) {
    await t.test(name, async sub => {
      const commands = [];
      const grant = { engine:'her-v2', provider_id: legacy ? undefined : from, provider:a };
      const raw = { id:'p29-fixture', name:'p29-fixture', type:'flex', activeBackend:'her-v3', online:true,
        provider:legacy ? from : a, model:'gpt-old', effort:'low', allowed_backends:[grant],
        backend_catalogue:{ok:true,backends:{'her-v3':{available:true,providers:Object.fromEntries([a,b].map(id => [
          id,{ available: !(disabled && id === from), status: disabled && id === from ? 'disabled' : '', label: id,
            models:['gpt-old','gpt-new'], efforts:['low','high'] },
        ]))}}} };
      const app = express();
      app.use(express.json());
      app.get('/', (_,res)=>res.type('html').send('<div id="root"></div><script type="module" src="/bundle.js"></script>'));
      app.get('/bundle.js',(_,res)=>res.type('text/javascript').send(outputFiles[0].text));
      app.get('/api/config',(_,res)=>res.json({agents:[workbenchConfigAgent(raw)]}));
      app.post('/fixture/command',(req,res)=>{
        const {command} = req.body;
        commands.push(command);
        if (command.startsWith('/provider ') && !stale) {
          grant.provider_id = command.slice('/provider '.length);
          raw.provider = a;
        }
        if (command.startsWith('/model ')) raw.model = command.slice('/model '.length);
        res.json({ok:true});
      });
      app.use((_,res)=>res.json({ok:true}));
      const server = await new Promise(resolve=>{ const s=app.listen(0,'127.0.0.1',()=>resolve(s)); });
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      sub.after(async()=> { await page.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); });
      await page.goto('http://127.0.0.1:'+server.address().port);
      const picker = page.getByRole('combobox', { name:'Model', exact:true });
      await picker.waitFor();
      assert.equal(await picker.inputValue(), encodeModelChoice('her-v3','gpt-old',from));
      assert.equal(await picker.evaluate(select=>select.selectedOptions[0].disabled), disabled);
      const wanted = encodeModelChoice('her-v3','gpt-new',to);
      await picker.selectOption(wanted);
      if (stale) {
        await page.locator('.runtime-apply-error').waitFor();
        assert.equal(await picker.inputValue(), encodeModelChoice('her-v3','gpt-old',from));
      } else {
        await page.waitForFunction(value => {
          const picker = document.querySelector('select[aria-label="Model"]');
          return picker && !picker.disabled && picker.value===value;
        }, wanted);
        assert.equal(await page.locator('.runtime-apply-error').count(), 0);
      }
      assert.deepEqual(commands, stale ? ['/provider '+to] : ['/provider '+to, '/model gpt-new']);
    });
  }
});
