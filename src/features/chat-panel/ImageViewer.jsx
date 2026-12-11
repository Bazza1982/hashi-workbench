import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IMAGE_VIEWER_DISMISS_DRAG_PX,
  IMAGE_VIEWER_DOUBLE_TAP_MS,
  IMAGE_VIEWER_DOUBLE_TAP_SLOP_PX,
  IMAGE_VIEWER_SWITCH_DRAG_PX,
  IMAGE_VIEWER_ZOOM_DOUBLE_TAP,
  IMAGE_VIEWER_ZOOM_MAX,
  IMAGE_VIEWER_ZOOM_MIN,
  IMAGE_VIEWER_ZOOM_WHEEL_STEP,
  clampImageViewerOffset,
  clampImageViewerZoom,
  imageViewerGeometry,
  imageViewerLabel,
  imageViewerOverview,
  imageViewerSimpleTheme,
  nextViewerIndex,
  previousViewerIndex,
  viewerIndexWithin,
  zoomImageViewerAt,
} from './imageViewerPolicy.js';
import { attachmentDownloadUrl } from './attachmentViewerPolicy.js';
import { useConversationImage } from './ConversationMedia.jsx';
import { openImageViewerHistory } from './imageViewerHistory.js';
import { useImageViewerFocus } from './imageViewerFocus.js';

function initialWindowRect() {
  const width = typeof window === 'undefined' ? 1200 : window.innerWidth;
  const height = typeof window === 'undefined' ? 800 : window.innerHeight;
  const marginX = Math.max(16, Math.round(width * 0.05));
  const marginY = Math.max(16, Math.round(height * 0.05));
  return { x: marginX, y: marginY, width: width - marginX * 2, height: height - marginY * 2 };
}

function constrainWindowRect(rect, viewport) {
  const width = Math.min(viewport.width, Math.max(Math.min(360, viewport.width), rect.width));
  const height = Math.min(viewport.height, Math.max(Math.min(280, viewport.height), rect.height));
  return {
    x: Math.max(0, Math.min(viewport.width - width, rect.x)),
    y: Math.max(0, Math.min(viewport.height - height, rect.y)),
    width,
    height,
  };
}

function pngBlobForClipboard(blob, image) {
  if (blob?.type === 'image/png') return Promise.resolve(blob);
  return new Promise((resolve, reject) => {
    try {
      if (!image?.naturalWidth || !image?.naturalHeight) throw new Error('image unavailable');
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('canvas unavailable');
      context.drawImage(image, 0, 0);
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('image conversion failed')), 'image/png');
    } catch (error) { reject(error); }
  });
}

// The viewer is portalled to the document so it is not clipped by chat panels.
export function ImageViewer({
  agentId,
  images = [],
  initialIndex = 0,
  labels = {},
  simpleTheme = '',
  onClose,
}) {
  const [index, setIndex] = useState(() => viewerIndexWithin(images, initialIndex));
  const [zoom, setZoom] = useState(IMAGE_VIEWER_ZOOM_MIN);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [gestureActive, setGestureActive] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [windowRect, setWindowRect] = useState(initialWindowRect);
  const [blobState, setBlobState] = useState({ src: '', value: null });
  const [status, setStatus] = useState('');
  const panelRef = useRef(null);
  const stageRef = useRef(null);
  const imageRef = useRef(null);
  const closedRef = useRef(false);
  const historyOwnerRef = useRef({ release: null, cleanup: null });
  const indexRef = useRef(index);
  const zoomRef = useRef(zoom);
  const offsetRef = useRef(offset);
  const pointersRef = useRef(new Map());
  const windowGestureRef = useRef(null);
  const gestureRef = useRef({
    mode: 'idle', startClientX: 0, startClientY: 0, startDistance: 0,
    startZoom: 1, startOffset: { x: 0, y: 0 }, startMidpoint: { x: 0, y: 0 },
    lastTapAt: 0, lastTapX: 0, lastTapY: 0, moved: false, wasPinch: false,
  });
  const geometry = useMemo(() => imageViewerGeometry(natural, viewport), [natural, viewport]);
  const geometryRef = useRef(geometry);
  const viewportRef = useRef(viewport);
  const limitsRef = useRef({ minimum: 1, maximum: IMAGE_VIEWER_ZOOM_MAX });
  geometryRef.current = geometry;
  viewportRef.current = viewport;
  limitsRef.current = {
    minimum: Math.min(1, 1 / geometry.scale),
    maximum: Math.max(IMAGE_VIEWER_ZOOM_MAX, 1 / geometry.scale),
  };
  indexRef.current = index;

  const setView = useCallback((nextZoom, nextOffset) => {
    zoomRef.current = nextZoom;
    offsetRef.current = nextOffset;
    setZoom(nextZoom);
    setOffset(nextOffset);
  }, []);

  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    const owner = historyOwnerRef.current;
    if (owner.cleanup !== null) window.clearTimeout(owner.cleanup);
    owner.release?.();
    owner.release = null;
    onClose?.();
  }, [onClose]);
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const owner = historyOwnerRef.current;
    // StrictMode immediately replays the effect; cancel its deferred cleanup
    // so that a replay does not create a second browser history entry.
    if (owner.cleanup !== null) window.clearTimeout(owner.cleanup);
    owner.cleanup = null;
    if (!owner.release) owner.release = openImageViewerHistory(window, () => closeRef.current());
    return () => {
      owner.cleanup = window.setTimeout(() => {
        owner.release?.();
        owner.release = null;
        owner.cleanup = null;
      }, 0);
    };
  }, []);

  useImageViewerFocus(panelRef, { pinned, active: images.length > 0 });

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      setViewport((previous) => previous.width === rect.width && previous.height === rect.height
        ? previous : { width: rect.width, height: rect.height });
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useEffect(() => {
    const adjusted = clampImageViewerOffset(offsetRef.current, geometry, viewport, zoomRef.current);
    if (adjusted.x !== offsetRef.current.x || adjusted.y !== offsetRef.current.y) {
      setView(zoomRef.current, adjusted);
    }
  }, [geometry, viewport, setView]);

  useEffect(() => {
    const onResize = () => setWindowRect((current) => constrainWindowRect(current, {
      width: window.innerWidth, height: window.innerHeight,
    }));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const current = images[viewerIndexWithin(images, index)];
  const src = useConversationImage(agentId, current);
  const blob = blobState.src === src ? blobState.value : null;
  const caption = imageViewerLabel(current);
  const filename = current?.filename || caption;
  const downloadUrl = src?.startsWith('blob:') ? src : attachmentDownloadUrl(agentId, current) || src;

  useEffect(() => {
    if (!src) return undefined;
    const controller = new AbortController();
    setBlobState({ src, value: null });
    setStatus('');
    void fetch(src, { cache: 'no-store', signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('image unavailable');
        return response.blob();
      })
      .then((value) => { if (value.type.startsWith('image/')) setBlobState({ src, value }); })
      .catch(() => { /* The visible image has its own loading/error state. */ });
    return () => controller.abort();
  }, [src]);

  const zoomAt = useCallback((desired, point) => {
    const limits = limitsRef.current;
    const next = clampImageViewerZoom(desired, limits.minimum, limits.maximum);
    const nextOffset = zoomImageViewerAt(offsetRef.current, point, zoomRef.current,
      next, geometryRef.current, viewportRef.current);
    setView(next, nextOffset);
  }, [setView]);
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onWheel = (event) => {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const point = { x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2 };
      const factor = event.deltaY < 0 ? IMAGE_VIEWER_ZOOM_WHEEL_STEP : 1 / IMAGE_VIEWER_ZOOM_WHEEL_STEP;
      zoomAtRef.current(zoomRef.current * factor, point);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  const stepImage = useCallback((direction) => {
    const next = direction > 0 ? nextViewerIndex(images, indexRef.current)
      : previousViewerIndex(images, indexRef.current);
    if (next === indexRef.current) return;
    setIndex(next);
    setView(1, { x: 0, y: 0 });
    setNatural({ width: 0, height: 0 });
    setLoaded(false);
    setFailed(false);
  }, [images, setView]);

  const toggleZoom = useCallback((point = { x: 0, y: 0 }) => {
    if (Math.abs(zoomRef.current - 1) > 0.001) setView(1, { x: 0, y: 0 });
    else zoomAt(IMAGE_VIEWER_ZOOM_DOUBLE_TAP, point);
  }, [setView, zoomAt]);

  const onStagePointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const stage = event.currentTarget;
    if (event.pointerType !== 'touch') {
      try { stage.setPointerCapture?.(event.pointerId); } catch { /* unsupported pointer capture */ }
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const gesture = gestureRef.current;
    gesture.moved = false;
    if (pointersRef.current.size === 2) {
      const [first, second] = [...pointersRef.current.values()];
      const rect = stage.getBoundingClientRect();
      gesture.mode = 'pinch';
      gesture.wasPinch = true;
      gesture.startDistance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      gesture.startZoom = zoomRef.current;
      gesture.startOffset = { ...offsetRef.current };
      gesture.startMidpoint = { x: (first.x + second.x) / 2 - rect.left - rect.width / 2,
        y: (first.y + second.y) / 2 - rect.top - rect.height / 2 };
    } else {
      gesture.mode = 'drag';
      gesture.startClientX = event.clientX;
      gesture.startClientY = event.clientY;
      gesture.startOffset = { ...offsetRef.current };
    }
    setGestureActive(true);
  };

  const onStagePointerMove = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const gesture = gestureRef.current;
    const dx = event.clientX - gesture.startClientX;
    const dy = event.clientY - gesture.startClientY;
    if (Math.abs(dx) + Math.abs(dy) > 6) gesture.moved = true;
    if (gesture.mode === 'pinch' && pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()];
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      const next = clampImageViewerZoom(gesture.startZoom * distance / gesture.startDistance,
        limitsRef.current.minimum, limitsRef.current.maximum);
      const rect = event.currentTarget.getBoundingClientRect();
      const midpoint = { x: (first.x + second.x) / 2 - rect.left - rect.width / 2,
        y: (first.y + second.y) / 2 - rect.top - rect.height / 2 };
      const ratio = next / gesture.startZoom;
      const nextOffset = clampImageViewerOffset({
        x: midpoint.x + (gesture.startOffset.x - gesture.startMidpoint.x) * ratio,
        y: midpoint.y + (gesture.startOffset.y - gesture.startMidpoint.y) * ratio,
      }, geometryRef.current, viewportRef.current, next);
      setView(next, nextOffset);
    } else if (gesture.mode === 'drag') {
      const nextOffset = clampImageViewerOffset({
        x: gesture.startOffset.x + dx, y: gesture.startOffset.y + dy,
      }, geometryRef.current, viewportRef.current, zoomRef.current);
      setView(zoomRef.current, nextOffset);
    }
  };

  const finishStageGesture = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* capture may already have been released */ }
    pointersRef.current.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (pointersRef.current.size === 1 && gesture.mode === 'pinch') {
      const remaining = [...pointersRef.current.values()][0];
      gesture.mode = 'drag';
      gesture.startClientX = remaining.x;
      gesture.startClientY = remaining.y;
      gesture.startOffset = { ...offsetRef.current };
    }
    if (pointersRef.current.size) return;
    const dx = event.clientX - gesture.startClientX;
    const dy = event.clientY - gesture.startClientY;
    const touchAtFit = event.pointerType === 'touch' && !gesture.wasPinch
      && Math.abs(zoomRef.current - 1) < 0.001;
    if (touchAtFit && dy > IMAGE_VIEWER_DISMISS_DRAG_PX && dy > Math.abs(dx)) {
      event.preventDefault();
      closeRef.current();
    } else if (touchAtFit && dx <= -IMAGE_VIEWER_SWITCH_DRAG_PX && Math.abs(dx) > Math.abs(dy)) {
      event.preventDefault();
      stepImage(1);
    } else if (touchAtFit && dx >= IMAGE_VIEWER_SWITCH_DRAG_PX && Math.abs(dx) > Math.abs(dy)) {
      event.preventDefault();
      stepImage(-1);
    } else if (!gesture.moved && !gesture.wasPinch) {
      const now = Date.now();
      if (now - gesture.lastTapAt <= IMAGE_VIEWER_DOUBLE_TAP_MS
          && Math.hypot(event.clientX - gesture.lastTapX, event.clientY - gesture.lastTapY)
            <= IMAGE_VIEWER_DOUBLE_TAP_SLOP_PX) {
        const rect = event.currentTarget.getBoundingClientRect();
        toggleZoom({ x: event.clientX - rect.left - rect.width / 2,
          y: event.clientY - rect.top - rect.height / 2 });
        gesture.lastTapAt = 0;
      } else {
        gesture.lastTapAt = now;
        gesture.lastTapX = event.clientX;
        gesture.lastTapY = event.clientY;
      }
    }
    gesture.mode = 'idle';
    gesture.wasPinch = false;
    setGestureActive(false);
  };

  const cancelStageGesture = () => {
    pointersRef.current.clear();
    gestureRef.current.mode = 'idle';
    gestureRef.current.wasPinch = false;
    setGestureActive(false);
  };

  const onWindowPointerDown = (event, mode) => {
    if (maximized || window.innerWidth <= 672 || event.button !== 0) return;
    if (mode === 'move' && event.target?.closest?.('button, a')) return;
    event.preventDefault();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* unsupported */ }
    windowGestureRef.current = { mode, x: event.clientX, y: event.clientY, rect: windowRect };
  };
  const onWindowPointerMove = (event) => {
    const gesture = windowGestureRef.current;
    if (!gesture) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    const candidate = gesture.mode === 'move'
      ? { ...gesture.rect, x: gesture.rect.x + dx, y: gesture.rect.y + dy }
      : { ...gesture.rect, width: gesture.rect.width + dx, height: gesture.rect.height + dy };
    setWindowRect(constrainWindowRect(candidate, { width: window.innerWidth, height: window.innerHeight }));
  };
  const finishWindowGesture = () => { windowGestureRef.current = null; };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeRef.current();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      stepImage(-1);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepImage(1);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomAt(zoomRef.current * IMAGE_VIEWER_ZOOM_WHEEL_STEP, { x: 0, y: 0 });
    } else if (event.key === '-') {
      event.preventDefault();
      zoomAt(zoomRef.current / IMAGE_VIEWER_ZOOM_WHEEL_STEP, { x: 0, y: 0 });
    }
  };

  const copyImage = async () => {
    try {
      if (!blob || !navigator.clipboard?.write || typeof ClipboardItem !== 'function') throw new Error('clipboard unavailable');
      const item = new ClipboardItem({ 'image/png': pngBlobForClipboard(blob, imageRef.current) });
      await navigator.clipboard.write([item]);
      setStatus(labels.imageViewerCopied || 'Image copied');
    } catch { setStatus(labels.imageViewerCopyFailed || 'Copy failed. Download the image instead.'); }
  };

  const shareImage = async () => {
    setStatus('');
    try {
      if (!blob || typeof navigator.share !== 'function' || typeof File !== 'function') throw new Error('share unavailable');
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) throw new Error('file sharing unavailable');
      await navigator.share({ files: [file], title: filename });
      setStatus('');
    } catch (error) {
      if (error?.name !== 'AbortError') {
        setStatus(labels.imageViewerShareUnavailable || 'File sharing is unavailable. Copy or download the image.');
      }
    }
  };

  if (!images.length || typeof document === 'undefined') return null;
  const displayRect = maximized && typeof window !== 'undefined'
    ? { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight } : windowRect;
  const style = { '--viewer-left': displayRect.x + 'px', '--viewer-top': displayRect.y + 'px',
    '--viewer-width': displayRect.width + 'px', '--viewer-height': displayRect.height + 'px' };
  const overview = imageViewerOverview(offset, geometry, viewport, zoom);
  const counter = (viewerIndexWithin(images, index) + 1) + ' / ' + images.length;
  const transform = 'translate(-50%, -50%) translate(' + offset.x + 'px, ' + offset.y + 'px) scale(' + zoom + ')';

  return createPortal(
    <div className="msg-image-viewer-root" data-pinned={pinned ? 'true' : undefined}
      data-simple-theme={imageViewerSimpleTheme(simpleTheme) || undefined}>
      {!pinned ? <div className="msg-image-viewer-backdrop" onClick={closeRef.current} /> : null}
      <div className="msg-image-viewer" ref={panelRef} tabIndex={-1}
        role={pinned ? 'region' : 'dialog'} aria-modal={pinned ? undefined : 'true'} aria-label={caption}
        data-gesture-active={gestureActive ? 'true' : undefined}
        data-maximized={maximized ? 'true' : undefined}
        style={style} onKeyDown={onKeyDown}>
        <header className="msg-image-viewer-topbar"
          title={labels.imageViewerMove || 'Drag to move'}
          onPointerDown={(event) => onWindowPointerDown(event, 'move')}
          onPointerMove={onWindowPointerMove} onPointerUp={finishWindowGesture}
          onPointerCancel={finishWindowGesture}>
          <strong className="msg-image-viewer-title" title={caption}>{caption}</strong>
          {images.length > 1 ? <span className="msg-image-viewer-counter" aria-live="polite">{counter}</span> : null}
          <span className="msg-image-viewer-window-actions">
            <button type="button" className="msg-image-viewer-desktop-action" onClick={() => setPinned(!pinned)}
              aria-pressed={pinned}>{pinned ? (labels.imageViewerUnpin || 'Unpin window') : (labels.imageViewerPin || 'Pin window')}</button>
            <button type="button" className="msg-image-viewer-desktop-action" onClick={() => setMaximized(!maximized)}>
              {maximized ? (labels.imageViewerRestore || 'Restore') : (labels.imageViewerMaximize || 'Maximize')}</button>
            <button type="button" className="msg-image-viewer-close" onClick={closeRef.current}
              aria-label={labels.imageViewerClose || 'Close'}>×</button>
          </span>
        </header>
        <div className="msg-image-viewer-controls">
          <button type="button" onClick={() => zoomAt(zoomRef.current / IMAGE_VIEWER_ZOOM_WHEEL_STEP, { x: 0, y: 0 })}
            aria-label={labels.imageViewerZoomOut || 'Zoom out'}>−</button>
          <span className="msg-image-viewer-zoom" aria-live="polite">{Math.round(zoom * geometry.scale * 100)}%</span>
          <button type="button" onClick={() => zoomAt(zoomRef.current * IMAGE_VIEWER_ZOOM_WHEEL_STEP, { x: 0, y: 0 })}
            aria-label={labels.imageViewerZoomIn || 'Zoom in'}>＋</button>
          <button type="button" onClick={() => setView(1, { x: 0, y: 0 })}>{labels.imageViewerFit || 'Fit'}</button>
          <button type="button" onClick={() => zoomAt(1 / geometry.scale, { x: 0, y: 0 })}>{labels.imageViewerActual || '100%'}</button>
          <span className="msg-image-viewer-spacer" />
          <button type="button" disabled={!blob || !loaded} onClick={() => void copyImage()}>
            {labels.imageViewerCopy || 'Copy image'}</button>
          <button type="button" title={labels.imageViewerPathUnavailable || 'The source did not provide a file path.'}
            onClick={() => setStatus(labels.imageViewerPathUnavailable || 'The source did not provide a file path.')}>
            {labels.imageViewerCopyPath || 'Copy path'}</button>
          {typeof navigator !== 'undefined' && typeof navigator.share === 'function'
            ? <button type="button" disabled={!blob} onClick={() => void shareImage()}>
              {labels.imageViewerShareFile || 'Share image'}</button> : null}
          <a href={downloadUrl} download={filename}>{labels.attachmentViewerDownload || 'Download'}</a>
        </div>
        <div className="msg-image-viewer-stage" ref={stageRef}
          onPointerDown={onStagePointerDown} onPointerMove={onStagePointerMove}
          onPointerUp={finishStageGesture} onPointerCancel={cancelStageGesture}>
          {failed || src === '' ? <span className="msg-image-viewer-error" role="status">
            {labels.imageViewerLoadFailed || 'Image failed to load.'}</span> : (
            <img ref={imageRef} className="msg-image-viewer-image" src={src || undefined} alt={caption}
              draggable={false} onLoad={(event) => {
                setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
                setLoaded(true);
              }} onError={() => setFailed(true)}
              style={{ width: geometry.width, height: geometry.height, transform, opacity: loaded ? 1 : 0 }} />
          )}
          {!loaded && !failed && src !== '' ? <span className="msg-image-viewer-loading">
            {labels.imageViewerLoading || 'Loading image…'}</span> : null}
          {loaded && zoom > 1.001 ? (
            <div className="msg-image-viewer-overview" aria-label={labels.imageViewerOverview || 'Image overview'}
              style={{ aspectRatio: natural.width + ' / ' + natural.height }}>
              <img src={src} alt="" draggable={false} />
              <span style={{ left: overview.left + '%', top: overview.top + '%',
                width: overview.width + '%', height: overview.height + '%' }} />
            </div>
          ) : null}
          {images.length > 1 ? <>
            <button type="button" className="msg-image-viewer-nav msg-image-viewer-nav-prev"
              onPointerDown={(event) => event.stopPropagation()} onClick={() => stepImage(-1)}
              aria-label={labels.imageViewerPrevious || 'Previous image'}>‹</button>
            <button type="button" className="msg-image-viewer-nav msg-image-viewer-nav-next"
              onPointerDown={(event) => event.stopPropagation()} onClick={() => stepImage(1)}
              aria-label={labels.imageViewerNext || 'Next image'}>›</button>
          </> : null}
        </div>
        {status ? <div className="msg-image-viewer-status" role="status">{status}</div> : null}
        <div className="msg-image-viewer-resize" role="separator" aria-label={labels.imageViewerResize || 'Resize window'}
          onPointerDown={(event) => onWindowPointerDown(event, 'resize')}
          onPointerMove={onWindowPointerMove} onPointerUp={finishWindowGesture}
          onPointerCancel={finishWindowGesture} />
      </div>
    </div>,
    document.body,
  );
}
