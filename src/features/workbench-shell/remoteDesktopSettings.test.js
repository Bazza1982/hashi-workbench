import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { mergeRemoteDesktopSettings,readRemoteDesktopSettings,useRemoteDesktopSettings,writeRemoteDesktopSettings } from './remoteDesktopSettings.js';
import { getSystemSettingsText } from './systemSettingsText.js';

const response=(body,{ status=200 }={}) => new Response(JSON.stringify(body),{
  status,headers:{ 'content-type':'application/json' },
});
const deferred=() => {
  let resolve,reject;
  const promise=new Promise((yes,no) => { resolve=yes;reject=no; });
  return { promise,resolve,reject };
};
const tick=() => new Promise(resolve => setImmediate(resolve));

test('desktop settings client reads and writes the installation revision',async () => {
  const calls=[];
  const fetchImpl=async (url,options={}) => {
    calls.push({ url,options });
    return response({ ok:true,enabled:true,revision:calls.length,ready:false,preparing:false });
  };
  const first=await readRemoteDesktopSettings({ fetchImpl });
  assert.equal(first.enabled,true);
  const second=await writeRemoteDesktopSettings(false,first.revision,{ fetchImpl });
  assert.equal(second.revision,2);
  assert.equal(calls[0].url,'/api/remotedesktop/settings');
  assert.equal(calls[1].options.method,'PATCH');
  assert.deepEqual(JSON.parse(calls[1].options.body),{ enabled:false,expected_revision:1 });
});

test('desktop settings client exposes revision-conflict state',async () => {
  const current={ ok:true,enabled:false,revision:7 };
  await assert.rejects(writeRemoteDesktopSettings(true,6,{
    fetchImpl:async () => response({ ok:false,error_code:'desktop_setting_revision_conflict',settings:current },{ status:409 }),
  }),error => error.code === 'desktop_setting_revision_conflict'
    && error.status === 409 && error.settings.revision === 7);
});

test('an older GET cannot overwrite settings returned by a successful PATCH',() => {
  const patched={ enabled:false,revision:8,ready:false,preparing:false,
    loading:false,saving:false,request_error:'' };
  const staleGet={ ok:true,enabled:true,revision:7,ready:true,preparing:false };
  assert.equal(mergeRemoteDesktopSettings(patched,staleGet),patched);
  assert.deepEqual(mergeRemoteDesktopSettings(patched,{
    ok:true,enabled:false,revision:8,ready:true,preparing:false,
  }),{ ...patched,ok:true,ready:true });
});

test('overlapping GET success and failure cannot end an active PATCH mutation',async t => {
  const dom=new JSDOM('<!doctype html><div id="root"></div>',{ url:'http://localhost/' });
  const saved=Object.fromEntries(['window','document','navigator','IS_REACT_ACT_ENVIRONMENT']
    .map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  Object.defineProperties(globalThis,{
    window:{ configurable:true,value:dom.window },
    document:{ configurable:true,value:dom.window.document },
    navigator:{ configurable:true,value:dom.window.navigator },
    IS_REACT_ACT_ENVIRONMENT:{ configurable:true,value:true },
  });
  const initial=deferred(),staleSuccess=deferred(),staleFailure=deferred(),patch=deferred();
  const reads=[initial,staleSuccess,staleFailure];
  const writes=[];
  const read=() => reads.shift().promise;
  const write=(enabled,revision) => { writes.push({ enabled,revision });return patch.promise; };
  let desktop;
  function Harness() { desktop=useRemoteDesktopSettings({ read,write });return null; }
  const root=createRoot(dom.window.document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key,descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });

  await act(async () => { root.render(React.createElement(Harness)); });
  await act(async () => {
    initial.resolve({ ok:true,enabled:true,revision:5,ready:true,preparing:false });
    await initial.promise;
  });
  assert.equal(desktop.loading,false);

  const successRequest=desktop.reload();
  const failureRequest=desktop.reload();
  let patchRequest;
  await act(async () => {
    patchRequest=desktop.setEnabled(false);
    await tick();
  });
  assert.deepEqual(writes,[{ enabled:false,revision:5 }]);
  assert.equal(desktop.saving,true);

  await act(async () => {
    staleSuccess.resolve({ ok:true,enabled:true,revision:5,ready:false,preparing:false });
    await successRequest;
  });
  assert.equal(desktop.saving,true);
  assert.equal(desktop.enabled,true);

  await act(async () => {
    staleFailure.reject(Object.assign(new Error('desktop_setting_request_failed'),{
      code:'desktop_setting_request_failed',
    }));
    await failureRequest;
  });
  assert.equal(desktop.saving,true);
  assert.equal(desktop.request_error,'');

  await act(async () => {
    patch.resolve({ ok:true,enabled:false,revision:6,ready:false,preparing:false });
    await patchRequest;
  });
  assert.equal(desktop.saving,false);
  assert.equal(desktop.enabled,false);
  assert.equal(desktop.revision,6);
});

test('desktop setting text is complete in every supported language',() => {
  for (const locale of ['en','ja','zh-CN','zh-TW']) {
    const text=getSystemSettingsText(locale);
    for (const key of ['desktopAccess','desktopAccessHint','desktopOn','desktopOff',
      'desktopPreparing','desktopReady','desktopEnabledUnavailable','desktopSaveFailed']) {
      assert.equal(typeof text[key],'string',`${locale} ${key}`);
      assert.ok(text[key].length > 0,`${locale} ${key}`);
    }
  }
});
