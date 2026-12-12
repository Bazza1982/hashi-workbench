import React from 'react';
import { createRoot } from 'react-dom/client';
import RemoteDesktopMode, { RemoteDesktopEntry } from './RemoteDesktopMode.jsx';
import FeedbackBannerHost from '../ui-experience/FeedbackBannerHost.jsx';
import '../../design-system/patterns/experience-feedback.css';
import '../../design-system/tokens.generated.css';

const calls = [];
const parameters = new URLSearchParams(location.search);
if (parameters.has('noFullscreen')) {
  Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
  Element.prototype.requestFullscreen = undefined;
}
if (parameters.has('rejectFullscreen')) {
  Element.prototype.requestFullscreen = () => Promise.reject(new DOMException('Fullscreen denied', 'NotAllowedError'));
}
if (parameters.has('rejectExitFullscreen')) {
  document.exitFullscreen = () => Promise.reject(new DOMException('Exit denied', 'NotAllowedError'));
}
const openErrorCode = parameters.has('failOpenSettings') ? 'desktop_settings_recovery_required' : 'desktop_unavailable';
let openFailures = parameters.has('failOpen') || parameters.has('failOpenSettings') ? 1 : 0;
let fixtureDisplays = parameters.has('fourDisplays') ? [
  { id:'display-a', x:0, y:0, width:1920, height:1080, primary:true },
  { id:'display-b', x:-1920, y:0, width:1920, height:1080, primary:false },
  { id:'display-c', x:0, y:-1200, width:1920, height:1200, primary:false },
  { id:'display-d', x:1920, y:0, width:1080, height:1920, primary:false },
] : parameters.has('multiDisplay') ? [
  { id:'display-a', x:0, y:0, width:1600, height:900, primary:true },
  { id:'display-b', x:1600, y:0, width:1600, height:900, primary:false },
] : [{ id:'display-a', x:0, y:0, width:1600, height:900, primary:true }];
let selectedDisplayIds = fixtureDisplays.map(display => display.id);
const canvas=document.createElement('canvas');canvas.width=1600;canvas.height=900;
canvas.getContext('2d').fillRect(0,0,1600,900);
const jpeg=Uint8Array.from(atob(canvas.toDataURL('image/jpeg').split(',')[1]),character=>character.charCodeAt(0));
const previewCanvas=document.createElement('canvas');previewCanvas.width=320;previewCanvas.height=180;
previewCanvas.getContext('2d').fillRect(0,0,320,180);
const previewJpeg=previewCanvas.toDataURL('image/jpeg').split(',')[1];
let firstFrame=true,layoutRevision='layout-a',switchDelayed=false;
let gapPending=false;
let frameLocked = false;
if (!parameters.has('live')) window.fetch = async (_url, options) => {
  const url = String(_url);
  // Topology guard: several enabled but unreachable HASHI peers are configured,
  // so any request naming one of them is recorded and refused the way an
  // offline peer answers. The entry must never produce such a request.
  const scopedBody = typeof options?.body === 'string' ? options.body : '';
  if (parameters.has('remotes') && scopedBody.includes('"connection_id"')) {
    let scoped = '';
    try { scoped = JSON.parse(scopedBody).connection_id || ''; } catch { scoped = ''; }
    if (scoped.startsWith('remote-')) {
      if (window.desktopTest?.remoteAttempts) window.desktopTest.remoteAttempts.push(scoped);
      return new Response(JSON.stringify({ ok: false, error_code: 'desktop_unreachable' }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
  }
  if (url.startsWith('/api/remotedesktop/clipboard/')) {
    // A local desktop has no clipboard bridge: HASHI answers 501 and the page must fall back.
    if (parameters.has('clipboardUnsupported')) return new Response(JSON.stringify({ ok: false, error_code: 'desktop_clipboard_unsupported' }), { status: 501, headers: { 'content-type': 'application/json' } });
    const answer = value => new Response(JSON.stringify({ ok: true, ...value }), { headers: { 'content-type': 'application/json' } });
    if (options?.body && typeof options.body !== 'string') {
      const query = new URLSearchParams(url.split('?')[1] || '');
      calls.push({ route: 'clipboard/push', binary: true, name: query.get('name'), auto_paste: query.get('auto_paste'),
        session_id: query.get('session_id'), lease_id: query.get('lease_id'), bytes: options.body.size || 0 });
      return answer({ kind: 'file', name: query.get('name'), bytes: options.body.size || 0 });
    }
    const payload = JSON.parse(options.body || '{}');
    if (url.startsWith('/api/remotedesktop/clipboard/pull')) {
      calls.push({ route: 'clipboard/pull', ...payload });
      if (parameters.has('pullDenied')) return new Response(JSON.stringify({ ok: false, error_code: 'desktop_clipboard_needs_control' }),
        { status: 409, headers: { 'content-type': 'application/json' } });
      if (parameters.has('pullImage')) return answer({ kind: 'image', mime: 'image/png', width: 1, height: 1,
        image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==' });
      if (parameters.has('pullEmpty')) return answer({ kind: 'empty' });
      return answer({ kind: 'text', text: 'Copied on the office PC' });
    }
    calls.push({ route: 'clipboard/push', ...payload });
    return answer({ kind: payload.kind, auto_paste: payload.auto_paste });
  }
  const request = JSON.parse(options.body);
  calls.push(request);
  const json = value => new Response(JSON.stringify({ ok: true, ...value }), {
    headers: { 'content-type': 'application/json' },
  });
  if (request.operation === 'input' && parameters.has('textRejected') && JSON.stringify(request).includes('"kind":"text"')) return new Response(JSON.stringify({ ok: false, error_code: 'desktop_input_rejected' }), { status: 422, headers: { 'content-type': 'application/json' } });
  if (request.operation === 'targets') return json({ targets: [{
    capability_id: 'target-a', instance_id: 'HASHI1', device_id: 'computer', user_session_id: '1',
  }] });
  if (request.operation === 'open' && openFailures-- > 0) return new Response(JSON.stringify({ ok: false, error_code: openErrorCode }), {
    status: 503, headers: { 'content-type': 'application/json' },
  });
  if (request.operation === 'open') return json({ session_id: 'session-a', displays:fixtureDisplays,
    display_revision:layoutRevision,view_sequence_supported:parameters.has('fourDisplays'), preview_supported:parameters.has('fourDisplays') && !parameters.has('noPreviews') });
  if (request.operation === 'previews') {
    if (parameters.has('previewDenied')) return new Response(JSON.stringify({ok:false,error_code:'desktop_session_forbidden'}),
      {status:403,headers:{'Content-Type':'application/json'}});
    if (parameters.has('delayPreviews')) await new Promise(resolve => { window.desktopTest.releasePreview = resolve; });
    return json({display_revision:layoutRevision,ttl_ms:4000,previews:request.options.display_ids.map(display_id => ({
      display_id,width:320,height:180,jpeg:previewJpeg,
    }))});
  }
  if (request.operation === 'view') {
    if(parameters.has('delaySwitch')&&!switchDelayed&&calls.filter(call=>call.operation==='view').length>1){
      switchDelayed=true;await new Promise(resolve=>{window.desktopTest.releaseSwitch=resolve;});
    }
    selectedDisplayIds = request.options.display_ids || [request.options.display_id];
    firstFrame = true;
    if(parameters.has('unknownSwitch')&&calls.filter(call=>call.operation==='view').length>1)
      return new Response(JSON.stringify({ok:false,error_code:'desktop_outcome_unknown'}),
        {status:502,headers:{'Content-Type':'application/json'}});
    return json({ view_revision:`view-${selectedDisplayIds.join('-')}` });
  }
  if (request.operation === 'frame' && request.engine_mode === 'turbo_tiles') {
    // Bounded capability negotiation: a supported endpoint answers in the
    // source-side engine's shape, an older one rejects the field it does not
    // know, and an endpoint without the feature answers plain.
    if (parameters.has('oldBackend')) return new Response(JSON.stringify({ ok: false,
      error_code: 'desktop_invalid_operation' }), {
      status: 400, headers: { 'content-type': 'application/json' } });
    if (!parameters.has('turbo')) return json({});
    const probe = new Uint8Array([137, 80, 78, 71]);
    return new Response(probe, { status: 200, headers: { 'content-type': 'application/octet-stream',
      'x-desktop-meta': JSON.stringify({ frame_id: 'probe-frame', view_revision: 'probe-view',
        width: 1600, height: 900, age_ms: 0, next_poll_ms: 500, encoding: 'keyframe',
        payload_length: probe.length,
        patches: [{ x: 0, y: 0, width: 1600, height: 900, offset: 0, length: probe.length,
          mime: 'image/jpeg' }] }) } });
  }
  if (request.operation === 'frame') {
    if (frameLocked) return Response.json({ ok: false, error_code: 'desktop_locked' }, { status: 423 });
    if(gapPending) { gapPending=false;await new Promise(resolve=>setTimeout(resolve,3600)); }
    const selected = fixtureDisplays.filter(display => selectedDisplayIds.includes(display.id));
    const left=Math.min(...selected.map(display=>display.x)),top=Math.min(...selected.map(display=>display.y));
    const right=Math.max(...selected.map(display=>display.x+display.width)),bottom=Math.max(...selected.map(display=>display.y+display.height));
    const rect={x:left,y:top,width:right-left,height:bottom-top};
    const width=1600,height=selected.length>1?450:900;
    const initial=firstFrame;firstFrame=false;return new Response(initial ? jpeg : null, {
    status: initial ? 200 : 204,
    headers: { 'content-type':'image/jpeg','x-desktop-meta': JSON.stringify({
      frame_id: `frame-${selectedDisplayIds.join('-')}`, view_revision: `view-${layoutRevision}-${selectedDisplayIds.join('-')}`,
      ...(selected.length===1?{display_id:selected[0].id}:{}),display_ids:selectedDisplayIds,
      width,height,rect,display_regions:selected.map(display=>({id:display.id,x:display.x,y:display.y,width:display.width,height:display.height})),
      displays:fixtureDisplays,display_revision:layoutRevision,age_ms: 0, next_poll_ms: 500,
      windows_locked:parameters.has('locked'),
    }) },
  }); }
  if (request.operation === 'control') return json({
    lease_id: 'lease-a', controlling: request.mode !== 'release',
  });
  if (request.operation === 'input') {
    if(parameters.has('frameGap') && request.event.kind==='down') gapPending=true;
    // The target acted on the key but the answer was lost on the way back:
    // the call above is already recorded, so the shortcut really happened.
    if(parameters.has('loseKeyAck') && request.event.kind==='key_down' && request.event.key==='PageDown')
      return new Response(JSON.stringify({ok:false,error_code:'desktop_outcome_unknown'}),
        {status:502,headers:{'Content-Type':'application/json'}});
    return json({seq:request.event.seq,injected:true});
  }
  return json({});
};
const mobile = new URLSearchParams(location.search).has('mobile');
// Defaults to en: the existing suites never pass the parameter.
const language = new URLSearchParams(location.search).get('language') || 'en';
document.body.classList.toggle('is-mobile', mobile);
const fixtureRoot=createRoot(document.getElementById('root'));
const settings={active:true,connectionId:parameters.has('multiDisplay')?'HASHI-MULTI':'HASHI1'};
function renderFixture(){
  if (parameters.has('remotes')) {
    const configuredRemotes = ['remote-1', 'remote-2', 'remote-3']
      .map((id, index) => ({ id, name: 'HASHI ' + (index + 1), enabled: true }));
    fixtureRoot.render(<RemoteDesktopEntry language={language} mobile={mobile}
      connections={configuredRemotes} onBack={() => {}} />);
    return;
  }
  if (parameters.has('live')) {
    fixtureRoot.render(<RemoteDesktopEntry language={language} mobile={mobile} onBack={() => {}} />);
    return;
  }
  const desktop=<RemoteDesktopMode connectionId={settings.connectionId} connectionScope="test" active={settings.active}
    language={language} mobile={mobile} readOnly={false} onBack={() => {}} onOpenSettings={() => { window.desktopTest.settingsOpened = true; }} />;
  fixtureRoot.render(parameters.has('banner') ?
    <div className="app is-mobile" style={{display:'flex',flexDirection:'column',height:'100vh'}}>
      {desktop}<FeedbackBannerHost text={{title:'App',dismiss:'Dismiss'}} onDismiss={()=>{}}
        banners={[{id:'update',title:'A Workbench update is ready.',persistent:true,actionLabel:'Reload',action:()=>{}}]} />
    </div> : desktop);
}
window.desktopTest = { calls, remoteAttempts: [], setActive(value){settings.active=value;renderFixture();},
  setConnection(value){settings.connectionId=value;renderFixture();},
  setFrameLocked(locked) {
    frameLocked = locked;
    if (!locked) firstFrame = true;
  },
  setDisplays(rows){
    fixtureDisplays=rows;
    selectedDisplayIds=selectedDisplayIds.filter(id=>rows.some(row=>row.id===id));
    if(!selectedDisplayIds.length)selectedDisplayIds=[(rows.find(row=>row.primary)||rows[0]).id];
    layoutRevision='layout-'+(++window.desktopTest.layoutSequence);firstFrame=true;
  },layoutSequence:0,displays:fixtureDisplays };
renderFixture();
