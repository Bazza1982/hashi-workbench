import { ProgressiveSpeechStream, requestProgressiveSpeech } from './progressiveSpeech.js';
const headers = { 'Content-Type': 'application/json', 'X-HASHI-Speech': '1' };
const listeners = new Set(), entries = new Map(), deleted = new Set();
let connectionEpoch = 0;
let connectionId = '', sequence = 0, controller = null;
let snapshot = { revision: 0, connectionId: '', entries: [], active: null, phase: 'idle', command: null };
const emit = update => {
  snapshot = { ...snapshot, ...update, revision: snapshot.revision + 1, entries: [...entries.values()] };
  for (const listener of listeners) listener();
};
export const subscribeReadings = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const readingSnapshot = () => snapshot;
export function rememberReading(record) {
  if (!record?.id || record.connection_id !== connectionId || deleted.has(record.id)) return;
  entries.set(record.id, record); emit({});
}
export function configureReadingConnection(id) {
  id = String(id || '');
  if (id === connectionId) return;
  const continuing = Boolean(snapshot.active?.reason !== 'voice_reply' && snapshot.active?.asset?.stream && !snapshot.active.asset.stream.stopped);
  if (!continuing) {
    sequence += 1; controller?.abort(); snapshot.active?.asset?.stream?.dispose();
  }
  connectionId = id; connectionEpoch += 1; entries.clear(); deleted.clear();
  emit(continuing ? { connectionId: id } : { connectionId: id, active: null, phase: 'idle', command: null, error: null });
}
async function json(response) {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const value = type === 'application/json' || type?.endsWith('+json')
    ? await response.json().catch(() => null) : null;
  if (!response.ok || value?.ok !== true) {
    const code = value?.error_code || 'speech_response_invalid';
    throw Object.assign(new Error(value?.error_message || code), { code, status: response.status });
  }
  return value;
}
const base = agent => '/api/agents/' + encodeURIComponent(agent) + '/speech/readings';
export async function loadReadings(agent, { before = '', fetchImpl = fetch } = {}) {
  const selected = connectionId, epoch = connectionEpoch;
  if (!selected) return null;
  const response = await fetchImpl(base(agent) + '?connection_id=' + encodeURIComponent(selected)
    + (before ? '&before=' + encodeURIComponent(before) : ''), { headers, signal: AbortSignal.timeout(30000) });
  const page = await json(response);
  if (connectionId !== selected || connectionEpoch !== epoch) return null;
  if (!before) {
    const keep = new Set((page.records || []).map(record => record?.id).filter(Boolean));
    const liveActiveId = snapshot.phase !== 'failed' && snapshot.phase !== 'stopped' ? snapshot.active?.id : null;
    for (const [id, existing] of entries) {
      if (existing.agent === agent && existing.connection_id === selected && !keep.has(id) && liveActiveId !== id) {
        entries.delete(id);
      }
    }
  }
  for (const record of page.records || []) if(!deleted.has(record.id))entries.set(record.id, record);
  emit({}); return page;
}
export async function requestSavedSpeech(agent, text, reason, language = '', fetchImpl = fetch, options = {}) {
  const selected = options.connectionId || connectionId;
  if (!connectionId && selected) configureReadingConnection(selected);
  if (!selected || selected !== connectionId) throw new Error('speech_connection_changed');
  sequence += 1; const attempt = sequence;
  controller?.abort(); snapshot.active?.asset?.stream?.dispose();
  controller = new AbortController();
  const voice = reason === 'voice_reply' || Boolean(options.source?.message_key);
  const active = { agent, id: voice ? 'voice-' + attempt : null, asset: null, connectionId: selected,
    reason, source: options.source };
  emit({ active, phase: 'preparing', command: null, error: null });
  try {
    const asset = await requestProgressiveSpeech(agent, text, reason, language, fetchImpl, {
      ...options, persistent: true, connectionId: selected,
      signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal,
      onCreated: record => {
        if (attempt !== sequence || selected !== connectionId) return;
        rememberReading(record);
        emit({ active: { ...active, id: record?.id || active.id, record } });
      },
      onStatus: record => { if (attempt === sequence) rememberReading(record); },
    });
    // F39: temporary delivery is valid audio. Play it through the job path and tell
    // the user it was not saved, instead of failing the read.
    if (attempt !== sequence || selected !== connectionId) { asset?.stream?.dispose(); return null; }
    if (!asset) { emit({ active: null, phase: 'idle' }); return null; }
    emit({ active: { ...active, id: asset.readingId || active.id, asset,
      record: snapshot.active?.record, storageDegraded: asset.storageDegraded === true }, phase: 'ready' });
    return asset;
  } catch (error) {
    if (attempt === sequence) emit({ phase: error?.name === 'AbortError' ? 'stopped' : 'failed', error });
    throw error;
  }
}
export function readingCommand(action) {
  emit({ command: { action, sequence: (snapshot.command?.sequence || 0) + 1 } });
}
export function readingPhase(id, phase) {
  if (snapshot.active?.id === id) emit({ phase });
}
export function stopReading() {
  sequence += 1; controller?.abort(); snapshot.active?.asset?.stream?.dispose();
  emit({ phase: 'stopped', command:{action:'stop',sequence:(snapshot.command?.sequence||0)+1} });
}
export async function readExistingMessage(record) {
  // Explicit reading may continue across navigation, even when reusing an automatic clip.
  if (snapshot.active?.id === record.id && snapshot.active.connectionId === record.connection_id) {
    if (snapshot.active.reason === 'voice_reply')
      emit({active: {...snapshot.active, reason:'message_read_aloud'}});
    if (['playing','preparing','waiting'].includes(snapshot.phase)) return;
  }
  return playSavedReading(record, fetch, 'message_read_aloud');
}
export async function playSavedReading(record, fetchImpl = fetch, reason = record.reason) {
  // F38: a saved reading belongs to the HASHI connection that produced it. Use
  // that connection instead of the current selection, so switching instances
  // does not make existing audio unplayable.
  const selected = record?.connection_id || '';
  if (!selected) throw new Error('speech_connection_changed');
  if (snapshot.active?.id === record.id && snapshot.active.asset && !snapshot.active.asset.stream?.stopped) {
    readingCommand(snapshot.phase === 'playing' ? 'pause' : snapshot.phase === 'ended' ? 'replay' : 'play');
    return;
  }
  sequence += 1; const attempt = sequence;
  controller?.abort(); snapshot.active?.asset?.stream?.dispose();
  controller = new AbortController();
  const active = { agent: record.agent, id: record.id, asset: null, connectionId: selected,
    reason, source:record.source, record };
  emit({ active, phase: 'preparing', command: null, error: null });
  const stream = new ProgressiveSpeechStream(base(record.agent) + '/' + record.id, fetchImpl, {
    persistent: true, connectionId: selected, signal: controller.signal,
    onStatus:record=>{if(attempt===sequence)rememberReading(record);},
  });
  try {
    const first = await stream.part(0);
    if (!first) throw new Error('speech_not_ready');
    if (attempt !== sequence) { stream.dispose(); return; }
    const asset = { stream, dataUrl: first.url, readingId: record.id };
    emit({ active: { ...active, asset }, phase: 'ready', error: null });
    return;
  } catch (error) {
    stream.dispose();
    if (attempt === sequence) emit({ phase: 'failed', error, failedReadingId: record.id });
    throw error;
  }
}
export function closeReadingDock() {
  const err = snapshot.error;
  const isMissing = err?.status === 404 || err?.code === 'HTTP_404' || err?.code === 'reading_not_found';
  if (snapshot.active?.id && snapshot.phase === 'failed' && snapshot.failedReadingId === snapshot.active.id && isMissing) {
    entries.delete(snapshot.active.id);
  }
  stopReading();
  emit({ active: null, phase: 'idle', error: null, failedReadingId: null });
}
export async function deleteReading(record, fetchImpl = fetch) {
  // F38: delete against the owning connection, not the current selection.
  const owner = record?.connection_id || connectionId;
  if (!owner) throw new Error('speech_connection_changed');
  const epoch = connectionEpoch;
  if (snapshot.active?.id === record.id) {
    stopReading(); emit({ active: null, phase: 'idle' });
  }
  const response = await fetchImpl(base(record.agent) + '/' + record.id + '?connection_id='
    + encodeURIComponent(owner), { method: 'DELETE', headers, signal: AbortSignal.timeout(30000) });
  if (response.status !== 204) await json(response);
  if(epoch!==connectionEpoch)return;
  deleted.add(record.id);entries.delete(record.id); emit({});
}
