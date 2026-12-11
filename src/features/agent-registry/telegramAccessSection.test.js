import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { summarizeUiElement } from '../../uiObservability.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const firstRevision = 'a'.repeat(64);
const secondRevision = 'b'.repeat(64);
let Section;
test.before(async () => {
  ({ default: Section } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './TelegramAccessSection.jsx';",
  }));
});

const json = (value, status=200) => new Response(JSON.stringify(value), {
  status, headers:{'Content-Type':'application/json'},
});
const snapshot = (revision=firstRevision) => ({
  ok:true, management_supported:true, agent_id:'momo', revision,
  primary_user_id:'1001', global_user_ids:['1001'], agent_user_ids:['2001'],
});

async function fixture(t, handler) {
  const dom = new JSDOM('<div id="root"></div>', {url:'https://workbench.invalid/',pretendToBeVisual:true});
  const calls = [], previous = {};
  const globals = {
    window:dom.window, document:dom.window.document, navigator:dom.window.navigator,
    Element:dom.window.Element, HTMLElement:dom.window.HTMLElement, Node:dom.window.Node, Event:dom.window.Event,
    MouseEvent:dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT:true,
    fetch:async (url, init={}) => {
      const call = {url:String(url), init}; calls.push(call);
      return handler(call);
    },
  };
  for (const [key,value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  }
  const root=createRoot(document.getElementById('root'));
  const props={agentId:'momo',connectionId:'hashi3',connectionScope:'https://hashi3.invalid',language:'en'};
  async function render(changes={}) {
    Object.assign(props,changes);
    await act(async () => {root.render(React.createElement(Section,props)); await new Promise(r=>setTimeout(r,0));});
    await act(async () => {await new Promise(r=>setTimeout(r,0));});
  }
  await render();
  t.after(async () => {
    await act(async()=>root.unmount());
    dom.window.close();
    for (const [key,descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
    }
  });
  return {calls,render};
}
async function click(el) {
  assert.ok(el, 'control exists');
  await act(async () => {el.dispatchEvent(new MouseEvent('click',{bubbles:true})); await new Promise(r=>setTimeout(r,0));});
}
async function input(selector, value) {
  const el=document.querySelector(selector); assert.ok(el, 'input exists');
  await act(async () => {Simulate.change(el,{target:{value}}); await new Promise(r=>setTimeout(r,0));});
}
const button = text => [...document.querySelectorAll('button')].find(el => el.textContent.trim()===text);
const writes = calls => calls.filter(call=>call.init.method==='PUT');

for (const failure of ['unsupported', 'legacy', 'server', 'network', 'malformed']) {
  test(`${failure} access status stays visible and can be retried`, async t => {
    let attempts = 0;
    const {calls} = await fixture(t, () => {
      if (++attempts > 1) return json(snapshot());
      if (failure === 'unsupported') return json({ok:false,error_code:'telegram_access_unavailable'},501);
      if (failure === 'legacy') return json({ok:false},404);
      if (failure === 'server') return json({ok:false},500);
      if (failure === 'malformed') return json({ok:true,management_supported:true});
      throw new TypeError('network unavailable');
    });
    assert.ok(document.querySelector('[data-telegram-access]'));
    assert.match(document.querySelector('[role="alert"]')?.textContent || '',
      failure === 'unsupported' || failure === 'legacy' ? /unavailable/i : /could not load/i);
    assert.equal(document.querySelector('[data-add-telegram="agent"]'), null);
    await click(button('Retry'));
    assert.equal(calls.length, 2);
    assert.ok(document.querySelector('[data-add-telegram="agent"]'));
    assert.equal(document.querySelector('[role="alert"]'), null);
  });
}

test('a late failed load cannot hide the newly selected Agent', async t => {
  let finish;
  const pending = new Promise(resolve => {finish = resolve;});
  const {render} = await fixture(t, call => call.url.includes('/other/')
    ? json({...snapshot(),agent_id:'other',agent_user_ids:['5555']}) : pending);
  await render({agentId:'other'});
  assert.match(document.body.textContent,/5555/);
  await act(async () => {
    finish(json({ok:false,error_code:'telegram_access_unavailable'},501));
    await new Promise(resolve => setTimeout(resolve,0));
  });
  assert.match(document.body.textContent,/5555/);
  assert.equal(document.querySelector('[role="alert"]'), null);
});

test('an unavailable global scope leaves Agent access usable and can be retried', async t => {
  let available=false;
  let current={...snapshot(),global_management_supported:false,
    global_user_ids:['1001','4001']};
  const {calls}=await fixture(t, call => {
    if (call.init.method==='PUT') {
      const body=JSON.parse(call.init.body);
      current={...current,revision:secondRevision,agent_user_ids:['2001',body.user_id]};
    }
    return json({...current,global_management_supported:available});
  });
  assert.match(document.body.textContent,/Global user changes are unavailable/);
  assert.equal(document.querySelector('[data-add-telegram="global"]').disabled,true);
  assert.equal(document.querySelector('[aria-label="Remove global user"]').disabled,true);
  assert.equal(document.querySelector('[data-add-telegram="agent"]').disabled,false);
  await input('[data-telegram-id="agent"]','3001');
  await click(document.querySelector('[data-add-telegram="agent"]'));
  assert.equal(JSON.parse(writes(calls)[0].init.body).scope,'agent');
  available=true;
  await click(button('Retry'));
  assert.equal(document.querySelector('[data-add-telegram="global"]').disabled,false);
  assert.equal(document.querySelector('[aria-label="Remove global user"]').disabled,false);
});

test('a newly unavailable global change shows a retry action', async t => {
  let blocked=true;
  const {calls}=await fixture(t, call => {
    if (call.init.method==='PUT' && blocked) return json({ok:false,error_code:'telegram_access_unavailable'},501);
    return json(snapshot());
  });
  await input('[data-telegram-id="global"]','3001');
  await click(document.querySelector('[data-add-telegram="global"]'));
  assert.match(document.querySelector('[role="alert"]').textContent,/Global user changes are unavailable/);
  assert.equal(writes(calls).length,1);
  blocked=false;
  await click(button('Retry'));
  assert.equal(document.querySelector('[role="alert"]'),null);
  assert.equal(document.querySelector('[data-add-telegram="global"]').disabled,false);
});

test('global and Agent users are saved separately with the displayed revision', async t => {
  let current=snapshot();
  const {calls} = await fixture(t, call => {
    if (call.init.method !== 'PUT') return json(current);
    const body=JSON.parse(call.init.body);
    if (body.scope==='global') current={...current,revision:secondRevision,global_user_ids:['1001',body.user_id]};
    else current={...current,revision:firstRevision,agent_user_ids:['2001',body.user_id]};
    return json(current);
  });
  assert.match(document.body.textContent,/All Agents/);
  assert.match(document.body.textContent,/This Agent/);
  assert.equal(document.querySelector('[aria-label="Remove global user"]'),null);
  await input('[data-telegram-id="global"]',' 3001 ');
  await click(document.querySelector('[data-add-telegram="global"]'));
  assert.deepEqual(JSON.parse(writes(calls)[0].init.body),{
    expected_revision:firstRevision,scope:'global',action:'add',user_id:'3001',
  });
  await input('[data-telegram-id="agent"]','4001');
  await click(document.querySelector('[data-add-telegram="agent"]'));
  assert.deepEqual(JSON.parse(writes(calls)[1].init.body),{
    expected_revision:secondRevision,scope:'agent',action:'add',user_id:'4001',
  });
  assert.match(writes(calls)[1].url,/\/api\/agents\/momo\/telegram-access$/);
});

test('invalid IDs are rejected and a conflict is not retried', async t => {
  const {calls} = await fixture(t, call => call.init.method==='PUT'
    ? json({ok:false,error_code:'telegram_access_changed'},409) : json(snapshot()));
  await input('[data-telegram-id="agent"]','-7');
  await click(document.querySelector('[data-add-telegram="agent"]'));
  assert.equal(writes(calls).length,0);
  await input('[data-telegram-id="agent"]','3001');
  await click(document.querySelector('[data-add-telegram="agent"]'));
  assert.equal(writes(calls).length,1);
  assert.match(document.body.textContent,/changed.*reload/i);
});

test('removal requires confirmation and remains tied to the selected Agent', async t => {
  const {calls,render} = await fixture(t, call => call.init.method==='PUT'
    ? json(snapshot(secondRevision)) : json(snapshot()));
  const remove = document.querySelector('[aria-label="Remove Agent user"]');
  assert.doesNotMatch(JSON.stringify(summarizeUiElement(remove)),/2001/);
  assert.equal(remove?.getAttribute('aria-describedby'),'telegram-access-entry-agent-2001');
  await click(remove);
  assert.equal(writes(calls).length,0);
  assert.match(document.body.textContent,/Remove access for 2001/);
  assert.doesNotMatch(JSON.stringify(summarizeUiElement(document.querySelector('[role="group"]'))),/2001/);
  assert.match(document.body.textContent,/Global access may still remain/);
  await render({agentId:'other'});
  assert.equal(button('Confirm removal'),undefined);
  assert.equal(writes(calls).length,0);
});

test('confirmed removal sends the exact selected ID and revision once', async t => {
  const {calls}=await fixture(t, call=>call.init.method==='PUT'
    ? json({...snapshot(secondRevision),agent_user_ids:[]}) : json(snapshot()));
  await click(document.querySelector('[aria-label="Remove Agent user"]'));
  await click(button('Confirm removal'));
  assert.deepEqual(JSON.parse(writes(calls)[0].init.body),{
    expected_revision:firstRevision,scope:'agent',action:'remove',user_id:'2001',
  });
  assert.equal(writes(calls).length,1);
  assert.doesNotMatch(document.body.textContent,/2001/);
});

test('configuring the first global user refreshes the parent credential state', async t => {
  let refreshed=0;
  const empty={...snapshot(),primary_user_id:null,global_user_ids:[]};
  const {render}=await fixture(t, call=>call.init.method==='PUT'
    ? json({...snapshot(secondRevision),primary_user_id:'3001',global_user_ids:['3001']})
    : json(empty));
  await render({onOwnerConfigured:()=>{refreshed+=1;}});
  await input('[data-telegram-id="global"]','3001');
  await click(document.querySelector('[data-add-telegram="global"]'));
  assert.equal(refreshed,1);
});

test('late mutation result from the previous Agent never updates the new Agent', async t => {
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const {calls,render}=await fixture(t, call => {
    if (call.init.method==='PUT') return pending;
    return json(call.url.includes('/other/') ? {...snapshot(),agent_id:'other',agent_user_ids:['5555']} : snapshot());
  });
  await input('[data-telegram-id="agent"]','3001');
  await click(document.querySelector('[data-add-telegram="agent"]'));
  assert.equal(writes(calls).length,1);
  await render({agentId:'other'});
  assert.match(document.body.textContent,/5555/);
  await act(async()=>{finish(json({...snapshot(secondRevision),agent_user_ids:['3001']}));await new Promise(r=>setTimeout(r,0));});
  assert.match(document.body.textContent,/5555/);
  assert.doesNotMatch(document.body.textContent,/3001/);
});
