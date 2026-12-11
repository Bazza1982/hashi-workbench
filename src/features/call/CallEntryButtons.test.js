import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

let Buttons;
test.before(async () => {
  ({ default: Buttons } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './CallEntryButtons.jsx';",
  }));
});

const launcher=overrides=>({
  capability:null,busy:false,phoneActive:false,phoneConfigured:true,canStart:true,
  translationActive:false,canStartTranslation:true,
  callConfigured:true,canStartDirect:true,directActive:false,
  returnToCall:()=>{},...overrides,
});

async function fixture(t,liveCall,{language='en',disabled=false}={}){
  const dom=new JSDOM('<div id="root"></div>',{url:'https://workbench.invalid/',pretendToBeVisual:true});
  const previous={};
  const globals={window:dom.window,document:dom.window.document,navigator:dom.window.navigator,
    Element:dom.window.Element,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node,
    Event:dom.window.Event,MouseEvent:dom.window.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true};
  for(const [key,value] of Object.entries(globals)){
    previous[key]=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  }
  const root=createRoot(document.getElementById('root'));
  await act(async()=>{root.render(React.createElement(Buttons,{liveCall,agentId:'arale',language,disabled}));});
  t.after(async()=>{
    await act(async()=>root.unmount());
    dom.window.close();
    for(const [key,descriptor] of Object.entries(previous)){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
    }
  });
  const buttons=()=>[...document.querySelectorAll('.call-entry-buttons .live-call-button')];
  const click=async index=>{await act(async()=>{buttons()[index].click();});};
  const hint=()=>document.querySelector('.call-entry-busy')?.textContent?.trim() || '';
  return {click,buttons,hint};
}

test('a wired but busy header entry says so instead of opening its setup panel', async t=>{
  const calls=[];
  const page=await fixture(t,launcher({busy:true,canStart:false,canStartTranslation:false,canStartDirect:false,
    openEntry:entrypoint=>{calls.push(entrypoint);return {ok:false,reason:'media_busy',entrypoint};}}),{disabled:true});

  assert.equal(page.buttons().length,3,'three fixed entries stay reachable while media is busy');
  assert.equal(page.hint(),'','no hint before the user asks for a call');

  await page.click(0);
  assert.deepEqual(calls,['phone'],'the header still routes the click through the launcher');
  assert.equal(page.hint(),'Another call or recording is using audio. Finish it, then start again.',
    'a busy wired entrance explains why nothing started');
  await page.click(2);
  assert.deepEqual(calls,['phone','call'],'each busy entrance reports through the same launcher');
  assert.equal(page.hint(),'Another call or recording is using audio. Finish it, then start again.');
});

test('an unwired entry opens its setup panel and a ready one starts, with no busy hint', async t=>{
  const actions=[];let wiring=true;
  const page=await fixture(t,launcher({openEntry:(entrypoint,agentId,options)=>{
    if(wiring){actions.push(['start',entrypoint,agentId,options.blocked]);return {ok:true};}
    actions.push(['settings',entrypoint,agentId,options.blocked]);return false;
  }}));

  await page.click(1);
  assert.deepEqual(actions,[['start','translate','arale',false]],'a wired, idle entry starts its product');
  assert.equal(page.hint(),'','starting never shows the busy hint');

  wiring=false;
  await page.click(1);
  assert.deepEqual(actions.at(-1),['settings','translate','arale',false],
    'an unwired entry still opens its own setup panel');
  assert.equal(page.hint(),'','setup is not reported as busy');
});
