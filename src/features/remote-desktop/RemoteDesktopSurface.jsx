import { useEffect, useRef, useState } from 'react';
import { chunkText, clamp, fitScale, pointInImage } from './remoteDesktopPolicy.js';
import { IME_LOCAL, IME_PASSTHROUGH, carrierInput, committedText, keyPlan } from './remoteDesktopIme.js';
import { cursorInSelectedDisplays, pointInSelectedDisplays } from './remoteDesktopDisplayPolicy.js';

export default function RemoteDesktopSurface({ url, frame, meta, client, controlling, paused, text, zoom, fullscreen, aim, onAim, onReset, dragActive = false, imeMode = IME_PASSTHROUGH }) {
  const image = useRef(null), photo = useRef(null), area = useRef(null), touches = useRef(new Map()), moved = useRef(false);
  const aimRef = useRef(aim); aimRef.current = aim;
  const pressedKeys = useRef(new Set());
  const carrier = useRef(null), composing = useRef(false);
  const localIme = imeMode === IME_LOCAL;
  const canInject = controlling && !paused;
  const [box, setBox] = useState({ width: 800, height: 450 });
  useEffect(() => { if (!controlling) { touches.current.clear(); pressedKeys.current.clear(); moved.current=true; } }, [controlling, client]);
  useEffect(() => {
    if (!frame?.canvas || !image.current || !meta) return;
    const context = image.current.getContext('2d', { alpha: false });
    context.drawImage(frame.canvas, 0, 0, meta.width, meta.height);
  }, [frame, meta]);
  useEffect(() => {
    const obs = new ResizeObserver(entries => {
      const r = entries[0]?.contentRect; if (r) setBox({ width: r.width, height: r.height });
    });
    obs.observe(area.current); return () => obs.disconnect();
  }, []);
  useEffect(() => {
    const element = area.current;
    const wheel = event => {
      if (!canInject) return;
      event.preventDefault();
      const p = pointInSelectedDisplays(pointInImage(event.clientX, event.clientY, picture()?.getBoundingClientRect()), meta);
      if (p) { const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1; client.input({ kind: 'wheel', ...p, delta: Math.max(-1200, Math.min(1200, Math.round(-event.deltaY * step))), horizontal: event.shiftKey }); }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [controlling, paused, client, meta]);
  useEffect(() => {
    const keyUp = event => {
      if (controlling && document.activeElement !== area.current && pressedKeys.current.has(event.code) && !(fullscreen && event.key === 'Escape')) {
        pressedKeys.current.delete(event.code);
        client.input({ kind: 'key_up', key: event.code });
      }
    };
    window.addEventListener('keyup', keyUp);
    return () => window.removeEventListener('keyup', keyUp);
  }, [client, controlling, fullscreen]);
  const picture = () => (image.current && image.current.style.display !== 'none' ? image.current : photo.current);
  const point = event => pointInImage(event.clientX, event.clientY, picture()?.getBoundingClientRect());
  const send = event => client.input(event);
  const touchClick = () => {
    const p = pointInSelectedDisplays(aimRef.current, meta);
    if (!p) return;
    send({ kind: 'move', ...p }); send({ kind: 'down', ...p, button: 'left' }); send({ kind: 'up', button: 'left' });
  };
  const down = event => {
    if (!canInject) return;
    event.preventDefault();
    if (localIme) focusCarrier(); else area.current.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY, startX:event.clientX, startY:event.clientY });
      moved.current = touches.current.size > 1;
    } else {
      const p = pointInSelectedDisplays(point(event), meta); if (!p) return;
      onAim(p); send({ kind: 'down', ...p, button: ['left','middle','right'][event.button] || 'left' });
    }
  };
  const move = event => {
    if (!canInject) return;
    if (event.pointerType === 'touch') {
      const last = touches.current.get(event.pointerId); if (!last) return;
      const dx = event.clientX-last.x, dy = event.clientY-last.y;
      touches.current.set(event.pointerId, { ...last, x: event.clientX, y: event.clientY });
      if (Math.hypot(event.clientX-last.startX,event.clientY-last.startY) > 4) moved.current = true;
      if (touches.current.size > 1) { send({ kind:'wheel', ...aimRef.current, delta: Math.max(-1200, Math.min(1200, Math.round(-dy*5))) }); return; }
      const r = picture()?.getBoundingClientRect(); if (!r) return;
      const p = { x: clamp(aimRef.current.x + dx / Math.max(200, r.width)), y: clamp(aimRef.current.y + dy / Math.max(200, r.height)) };
      aimRef.current = p; onAim(p);
      const selected = pointInSelectedDisplays(p, meta); if (selected) send({ kind:'move', ...selected });
    } else {
      const p = point(event); if (p) {
        onAim(p); const selected = pointInSelectedDisplays(p, meta); if (selected) send({ kind:'move', ...selected });
      }
    }
  };
  const up = event => {
    if (event.pointerType === 'touch') {
      const active = touches.current.delete(event.pointerId);
      if (active && !moved.current && canInject) touchClick();
    } else if (controlling) send({ kind:'up', button:['left','middle','right'][event.button] || 'left' });
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const cancel = () => { touches.current.clear(); pressedKeys.current.clear(); composing.current = false; moved.current=true; if (controlling) send({ kind:'reset' }); onReset?.(); };
  const sendText = value => { for (const chunk of chunkText(value)) send({ kind:'text', text:chunk }); };
  const key = (event, pressed) => {
    if (!controlling) return;
    if (fullscreen && event.key === 'Escape' && !event.shiftKey) { event.preventDefault(); return; }
    if (event.key === 'Escape' && event.shiftKey) { event.preventDefault(); void client.release(); return; }
    if (pressed && paused) return; // new presses/text are blocked while paused; key_up stays available
    // Mid-composition keystrokes belong to the local input method; forwarding
    // them would type raw pinyin into the remote document.
    if (composing.current) return;
    const plan = keyPlan(event, imeMode);
    if (!plan) return;
    // Ctrl/Cmd+V is this page's own clipboard capture gesture: a browser only
    // emits `paste` while the keystroke keeps its default action. The chord is
    // NOT forwarded — the upload carries its own paste request, and forwarding
    // it too made the remote paste its old clipboard first (two pastes).
    const captureChord = pressed && (event.ctrlKey || event.metaKey) && !event.altKey
      && String(event.key).toLowerCase() === 'v';
    if (captureChord) return;
    event.preventDefault();
    if (plan.kind === 'text') { if (pressed) sendText(plan.text); return; }
    if (pressed) { pressedKeys.current.add(plan.code); send({kind:'key_down',key:plan.code}); }
    else if (pressedKeys.current.delete(plan.code)) send({kind:'key_up',key:plan.code});
  };
  // Local input method carrier: an editable element is the only way a browser
  // starts composition; only committed text leaves this machine.
  const carrierEvents = localIme ? {
    onCompositionStart: () => { composing.current = true; },
    onCompositionUpdate: () => { composing.current = true; },
    onCompositionEnd: event => {
      composing.current = false;
      if (event.currentTarget) event.currentTarget.value = '';
      const data = committedText(event.data);
      if (data) sendText(data);
    },
    onBeforeInput: event => {
      const native = event.nativeEvent;
      if (native?.isComposing || composing.current) return;
      if (native?.inputType === 'insertCompositionText' || native?.inputType === 'insertFromComposition') return;
      const data = committedText(event.data);
      if (!data) return;
      event.preventDefault();
      if (event.currentTarget) event.currentTarget.value = '';
      sendText(data);
    },
    onInput: event => {
      // A mid-composition input event carries the preedit: clearing the carrier
      // here would discard the composition and lose the committed text.
      const element = event.currentTarget;
      const plan = carrierInput(element?.value ?? '', event.nativeEvent, composing.current);
      if (!plan.clear) return;
      if (element) element.value = '';
      if (plan.send) sendText(plan.send);
    },
  } : null;
  const focusCarrier = () => { if (!localIme) return; carrier.current?.focus({ preventScroll: true }); };
  const scale = fitScale(meta, box, zoom);
  const width = meta ? Math.max(0, Math.floor(meta.width*scale)) : 0, height = meta ? Math.max(0, Math.floor(meta.height*scale)) : 0;
  const cursor = meta?.cursor;
  const remote = cursorInSelectedDisplays(cursor, meta) && meta?.rect
    ? { x:(cursor.x-meta.rect.x)/meta.rect.width, y:(cursor.y-meta.rect.y)/meta.rect.height } : null;
  return <div ref={area} className={`vd-surface${controlling ? ' is-controlling' : ''}`} tabIndex={0}
    aria-label={text.title} onKeyDown={e => key(e, true)} onKeyUp={e => key(e, false)} onBlur={e => {
      // An explicit drag keeps the remote button down until the drop control ends it.
      if (dragActive) return;
      if (!e.relatedTarget?.nodeType || !e.currentTarget.contains(e.relatedTarget)) cancel();
    }}>
    {localIme ? <textarea ref={carrier} className="vd-ime-carrier" aria-hidden="true" tabIndex={-1}
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-ime-carrier="true"
      {...carrierEvents} /> : null}
    {(frame || url) && meta ? <div className="vd-image-wrap" style={{ width, height }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
      onContextMenu={e => e.preventDefault()}>
      <canvas ref={image} width={meta.width} height={meta.height} aria-label={text.title} style={{ width, height, display: frame ? 'block' : 'none' }} />
      <img ref={photo} src={url} alt={text.title} draggable={false} width={width} height={height} style={{ width, height, display: frame ? 'none' : 'block' }} />
      {remote && remote.x >= 0 && remote.x <= 1 && remote.y >= 0 && remote.y <= 1 ? <svg className="vd-remote-cursor" style={{ left:`${remote.x*100}%`, top:`${remote.y*100}%` }} viewBox="0 0 20 24" aria-hidden="true"><path d="M1 1v19l5-5 4 8 4-2-4-8h8Z" /></svg> : null}
      {controlling ? <span className="vd-aim" style={{ left:`${aim.x*100}%`, top:`${aim.y*100}%` }} aria-hidden="true" /> : null}
    </div> : <span className="vd-loading" role="status">{text.busy}</span>}
  </div>;
}
