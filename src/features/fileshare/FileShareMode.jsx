import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {FileShareDialog,SharedFilePreview} from './FileShareViews.jsx';
export {FileShareDialog,SharedFilePreview,SharedFileCanvasCard} from './FileShareViews.jsx';
import {FileLibraryMode} from './FileLibraryMode.jsx';
import {deviceFileCopies} from './fileLibraryOffline.js';
import { fileShareText } from './fileShareText.js';
import { shareRequest, shareMutation, uploadSharedFile, sharedFileAttachment } from './fileShareClient.js';
import { fileShareContentUrl, fileShareLink, formatFileBytes, FILESHARE_ID, FILESHARE_ZIP_MAX_FILES, FILESHARE_ZIP_MAX_BYTES } from '../../../shared/fileshare_contract.js';
import { splitFileShareName, renamedFileShareName } from './fileShareName.js';
import { startVisibleTaskPolling } from '../workbench-runtime/visiblePolling.js';
import './fileshare.css';

function FileShareIcon({kind}) {
  const paths={
    back:<path d="m10 5-7 7 7 7M3 12h18" />,
    upload:<><path d="M12 16V3m-5 5 5-5 5 5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></>,
    refresh:<><path d="M20 7a9 9 0 1 0 1 8M20 3v5h-5" /></>,
    download:<><path d="M12 3v12m-5-5 5 5 5-5M4 17v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></>,
  };
  return <svg className="fileshare-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}
export default function FileShareMode({ language = 'en', agents = [], connectionId, onSendToAgent, onSendToCanvas, onBack }) {
  const text = fileShareText(language);
  const [library,setLibrary] = useState({files:[],host_references:false,limits:{}}), [loading,setLoading] = useState(true);
  const [query,setQuery] = useState(''), [sort,setSort] = useState('newest'), [selected,setSelected] = useState([]);
  const [notice,setNotice] = useState(''), [error,setError] = useState(''), [syncError,setSyncError] = useState(''), [viewer,setViewer] = useState(null);
  const [menu,setMenu] = useState(null), [dialog,setDialog] = useState(null), [value,setValue] = useState('');
  const [busy,setBusy] = useState(false), [progress,setProgress] = useState(null), [dragging,setDragging] = useState(false);
  const input = useRef(null), uploadController = useRef(null), mounted = useRef(true), readSequence = useRef(0);
  const listRequest = useRef(null);
  const refresh = useCallback(({ invalidate = false } = {}) => {
    // Manual/poll reads share one request. A confirmed write invalidates a read
    // started before it; even transports ignoring abort cannot publish its result.
    if (listRequest.current && !invalidate) return listRequest.current.promise;
    const sequence = ++readSequence.current;
    listRequest.current?.cancel();
    const request = { controller: new AbortController() };
    // Abort alone is insufficient: a transport or response body can ignore it.
    // Settling our own boundary releases the visible scheduler and manual waiters.
    const cancelled = new Promise((_, reject) => {
      request.cancel = (reason = new DOMException('Cancelled', 'AbortError')) => {
        reject(reason); request.controller.abort(reason);
      };
    });
    const deadline = setTimeout(() => request.cancel(
      new DOMException('File list request timed out', 'TimeoutError'),
    ), 30000);
    listRequest.current = request;
    request.promise = (async () => {
      try {
        const next = await Promise.race([
          shareRequest('', { signal: request.controller.signal }), cancelled,
        ]);
        if (mounted.current && sequence === readSequence.current) {
          setLibrary(next); setLoading(false); setSyncError('');
          setSelected(previous=>previous.filter(id=>next.files.some(file=>file.file_id===id)));
        }
        return next;
      } catch (err) {
        if (mounted.current && sequence === readSequence.current && err.name !== 'AbortError') {
          const saved=!err.status?await deviceFileCopies({activate:true}).catch(()=>[]):[];
          if(saved.length&&sequence===readSequence.current)setLibrary({library_version:1,device_offline:true,files:saved,connections:[],settings:{},total:saved.length});
          setSyncError(text.syncError); setLoading(false);
        }
        throw err;
      } finally {
        clearTimeout(deadline);
        if (listRequest.current === request) listRequest.current = null;
      }
    })();
    return request.promise;
  },[text.syncError]);
  useEffect(() => {
    mounted.current = true;
    if(library.library_version===1)return;
    const cancelRead = () => {
      readSequence.current++;
      listRequest.current?.cancel(); listRequest.current = null;
    };
    const visibility = () => { if (document.visibilityState === 'hidden') cancelRead(); };
    // File Share opts into cancelling hidden reads; other polling consumers keep
    // their existing wait-for-completion behavior.
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', cancelRead);
    const stop = startVisibleTaskPolling(resumed => refresh({ invalidate: resumed }), 10000);
    return () => {
      mounted.current = false; stop(); cancelRead();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', cancelRead);
      uploadController.current?.abort();
    };
  },[refresh,library.library_version]);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('sharedFile');
    if (FILESHARE_ID.test(String(id))) {
      const file = library.files.find(item=>item.file_id===id);
      if (file) {
        // Consume the open-file command before the viewer adds its history entry.
        // Closing or refreshing must not reopen a preview the user already closed.
        const url=new URL(window.location.href);url.searchParams.delete('sharedFile');
        window.history.replaceState(window.history.state,'',url);
        setViewer(previous => previous || file);
      }
    }
  },[library.files]);
  const files = useMemo(() => library.files.filter(file=>file.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    .sort((a,b)=>sort==='name' ? a.name.localeCompare(b.name) : sort==='size' ? b.size-a.size : b.created_at.localeCompare(a.created_at)),
    [library.files,query,sort]);
  const zipSelection = library.files.filter(file=>selected.includes(file.file_id));
  const canDownloadSelection = selected.length > 0 && selected.length <= FILESHARE_ZIP_MAX_FILES
    && zipSelection.length === selected.length && zipSelection.every(file=>file.available)
    && zipSelection.reduce((sum,file)=>sum+file.size,0) <= FILESHARE_ZIP_MAX_BYTES;
  async function perform(operation, success) {
    setError(''); setNotice(''); setBusy(true); setMenu(null);
    try { await operation(); if (mounted.current) { if (success) setNotice(success); setDialog(null); await refresh({ invalidate: true }).catch(()=>{}); } }
    catch (err) {
      if (mounted.current) setError(err.code === 'fileshare_conflict' ? text.conflict
        : err.code === 'fileshare_permission_failed' ? text.permissionError
        : err.code === 'fileshare_draft_staging_unknown' ? text.draftStagingUnknown
        : err.partial ? text.draftPending
        : err.message === 'fileshare_draft_offline' ? text.draftOffline
        : err.message === 'fileshare_draft_stale' ? text.draftStale
        : err.message === 'fileshare_draft_unavailable' ? text.draftUnavailable
        : err.message === 'fileshare_draft_conflict' ? text.draftConflict
        : err.message === 'fileshare_attachment_limit' ? text.attachmentLimit : text.error);
    } finally { if (mounted.current) setBusy(false); }
  }
  async function upload(filesToUpload) {
    if (loading || !filesToUpload.length || uploadController.current) return;
    const controller = new AbortController(); uploadController.current=controller;
    setError(''); setNotice('');
    try {
      for (const file of filesToUpload) {
        if (file.size > library.limits.file_bytes) throw new Error('fileshare_too_large');
        setProgress({name:file.name,loaded:0,total:file.size});
        await uploadSharedFile(file,{signal:controller.signal,onProgress:(loaded,total)=>{
          if (mounted.current) setProgress({name:file.name,loaded,total});
        }});
        if (mounted.current) await refresh({ invalidate: true }).catch(()=>{});
      }
      if (mounted.current) setNotice(text.done);
    } catch (err) {
      if (mounted.current && err.name !== 'AbortError') setError(err.code === 'fileshare_too_large' || err.message === 'fileshare_too_large' ? text.uploadLimit : text.uploadError);
    } finally { uploadController.current=null; if (mounted.current) { setProgress(null); void refresh().catch(()=>{}); } }
  }
  async function addHostFiles(droppedFiles) {
    const native = window.hashiWorkbench;
    const picker = droppedFiles ? native?.referenceDroppedSharedFiles : native?.selectSharedFiles;
    if (!picker) { setDialog({type:'reference'}); setValue(''); return; }
    await perform(async () => {
      const result = await picker(droppedFiles || {title:text.addReference});
      if (result?.cancelled) return;
      if (!result?.ok) {
        const error = new Error(result?.error_code || 'fileshare_selection_failed');
        error.code = result?.error_code;
        throw error;
      }
      for (const localPath of result.paths || []) await shareMutation('/references','POST',{path:localPath});
    },text.done);
  }
  function receiveFiles(items) {
    const list = [...items].filter(file=>file instanceof File);
    if (library.host_references && window.hashiWorkbench?.referenceDroppedSharedFiles) void addHostFiles(list);
    else void upload(list);
  }
  const openDialog = (type,file) => { setMenu(null); setDialog({type,file}); setValue(type==='rename' ? splitFileShareName(file.name).basename : ''); };
  async function submitDialog() {
    const file = dialog.file;
    if (dialog.type === 'agent') {
      if (!value) return;
      return perform(()=>onSendToAgent(file,value),text.agentDone);
    }
    if (dialog.type === 'remove') return perform(()=>shareMutation('/files/'+file.file_id,'DELETE',{expected_revision:file.revision}),text.done);
    if (dialog.type === 'reference') return perform(()=>shareMutation('/references','POST',{path:value}),text.done);
    const name=dialog.type==='rename' ? renamedFileShareName(file.name,value) : null;
    if (dialog.type==='rename' && !name) return;
    const body = {expected_revision:file.revision, ...(dialog.type==='rename' ? {name} : {path:value})};
    return perform(()=>shareMutation('/files/'+file.file_id,'PATCH',body),text.done);
  }
  function downloadSelected() {
    const form = document.createElement('form');
    form.method='POST'; form.action='/api/fileshare/download';
    const field=document.createElement('input'); field.type='hidden'; field.name='selection'; field.value=JSON.stringify(selected);
    form.append(field); document.body.append(form); form.submit(); form.remove();
  }
  if(library.library_version===1)return <FileLibraryMode initialLibrary={library} language={language} agents={agents} connectionId={connectionId}
    onSendToAgent={onSendToAgent} onSendToCanvas={onSendToCanvas} onBack={onBack}/>;
  return <main className={'fileshare-mode' + (dragging ? ' is-dragging' : '')} data-testid="fileshare-mode"
    onDragOver={event=>{if (event.dataTransfer.types.includes('Files')) {event.preventDefault();if(!loading)setDragging(true);}}}
    onDragLeave={event=>{if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);}}
    onDrop={event=>{event.preventDefault();setDragging(false);if(!loading)receiveFiles(event.dataTransfer.files);}}
    onPaste={event=>{if (loading || ['INPUT','TEXTAREA'].includes(event.target.tagName)) return;
      const pasted=[...event.clipboardData.files]; if (pasted.length) {event.preventDefault();void upload(pasted);}}}>
    <header className="fileshare-heading">
      <div className="fileshare-intro"><div className="fileshare-title-row">
        {onBack ? <button type="button" className="fileshare-icon-button" data-ui-variant="quiet" aria-label={text.back} title={text.back} onClick={onBack}><FileShareIcon kind="back" /></button> : null}
        <h1>{text.title}</h1>
      </div><p>{text.hint}</p></div>
      <div className="fileshare-primary-actions">
        <button type="button" data-ui-variant="primary" onClick={()=>input.current?.click()} disabled={loading || Boolean(progress)}><FileShareIcon kind="upload" />{text.upload}</button>
        {library.host_references ? <button type="button" className="fileshare-host-action" data-ui-variant="secondary" onClick={()=>void addHostFiles()} disabled={busy}>{text.addReference}</button> : null}
        <button type="button" className="fileshare-icon-button" data-ui-variant="secondary" aria-label={text.refresh} title={text.refresh} onClick={()=>void refresh().catch(()=>{})}><FileShareIcon kind="refresh" /></button>
      </div>
    </header>
    {!loading ? <input ref={input} type="file" multiple hidden onChange={event=>{void upload([...event.target.files]);event.target.value='';}} /> : null}
    <p className="fileshare-drop-hint">{text.paste} <small>{text.hostHint}</small></p>
    {library.host_references && window.hashiWorkbench?.selectSharedFiles ? <p className="fileshare-drop-hint">{text.permissionHint}</p> : null}
    {progress ? <div className="fileshare-progress" role="status">
      <span>{text.uploading}: {progress.name}</span>
      <progress max={progress.total || 1} value={progress.loaded} />
      <span>{Math.min(100,Math.round(100*progress.loaded/(progress.total || 1)))}%</span>
      <button type="button" onClick={()=>uploadController.current?.abort()}>{text.cancel}</button>
    </div> : null}
    {syncError ? <p role="alert" data-testid="fileshare-sync-error">{syncError}</p> : null}
    {error ? <p role="alert" data-testid="fileshare-operation-error">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    <div className="fileshare-toolbar fileshare-filters">
      <input className="fileshare-search" aria-label={text.search} placeholder={text.search} value={query} onChange={event=>setQuery(event.target.value)} type="search" />
      <select aria-label={text.newest} value={sort} onChange={event=>setSort(event.target.value)}>
        <option value="newest">{text.newest}</option><option value="name">{text.name}</option><option value="size">{text.size}</option>
      </select>
      <button type="button" data-ui-variant="quiet" onClick={()=>setSelected(files.map(file=>file.file_id))}>{text.selectAll}</button>
    </div>
    {selected.length ? <div className="fileshare-selection-bar">
      <span>{selected.length} {text.selected}</span>
      <button type="button" data-ui-variant="primary" title={text.zipHint.replace('{count}', FILESHARE_ZIP_MAX_FILES).replace('{size}', formatFileBytes(FILESHARE_ZIP_MAX_BYTES))} onClick={downloadSelected} disabled={!canDownloadSelection}><FileShareIcon kind="download" />{text.downloadSelected}</button>
      <button type="button" data-ui-variant="quiet" onClick={()=>setSelected([])}>{text.clear}</button>
    </div> : null}
    {loading ? <p role="status">{text.loading}</p> : !files.length && !syncError ? <p className="fileshare-empty">{query ? text.noMatch : text.empty}</p> : null}
    <div className="fileshare-grid">
      {files.map(file=><article className={'fileshare-file'+(selected.includes(file.file_id) ? ' is-selected' : '')} key={file.file_id} data-file-id={file.file_id}
        onContextMenu={event=>{event.preventDefault();setMenu(file.file_id);}}>
        <div className="fileshare-file-heading">
          <input type="checkbox" aria-label={text.select + ': ' + file.name} checked={selected.includes(file.file_id)}
            onChange={event=>setSelected(previous=>event.target.checked ? [...previous,file.file_id] : previous.filter(id=>id!==file.file_id))} />
          <button type="button" className="fileshare-menu-button" data-ui-variant="quiet" aria-label={text.actions + ': ' + file.name}
            aria-expanded={menu===file.file_id} onClick={()=>setMenu(previous=>previous===file.file_id ? null : file.file_id)}>⋯</button>
        </div>
        <button type="button" className="fileshare-preview-button" data-ui-variant="quiet" disabled={!file.available} onClick={()=>setViewer(file)}>
          {file.preview_kind==='image' && file.available ? <img loading="lazy" alt="" src={'/api/fileshare/files/'+file.file_id+'/thumbnail'}
            onError={event=>{event.currentTarget.style.visibility='hidden';}} /> : <span className="fileshare-file-icon" aria-hidden="true">{file.preview_kind==='video' ? '▷' : file.preview_kind==='audio' ? '♫' : '▤'}</span>}
          <strong dir="auto">{file.name}</strong>
        </button>
        <small>{formatFileBytes(file.size)} · {file.source==='reference' ? text.reference : text.uploaded}</small>
        {!file.available ? <p className="fileshare-missing">{text.missing}</p> : null}
        <a className="fileshare-download" data-ui-component="button" data-ui-variant="quiet" href={fileShareContentUrl(file.file_id,true)} download={file.name}><FileShareIcon kind="download" />{text.download}</a>
        {menu===file.file_id ? <div className="fileshare-actions" role="group" aria-label={text.actions} onKeyDown={event=>{if(event.key==='Escape')setMenu(null);}}>
          <button type="button" disabled={!file.available} onClick={()=>{setViewer(file);setMenu(null);}}>{text.preview}</button>
          <button type="button" disabled={!file.available || !onSendToAgent || !agents.length} title={!onSendToAgent ? text.agentUnavailable : undefined} onClick={()=>openDialog('agent',file)}>{text.toAgent}</button>
          <button type="button" disabled={busy || !onSendToCanvas} onClick={()=>void perform(()=>onSendToCanvas(file),text.canvasDone)}>{text.toCanvas}</button>
          <button type="button" onClick={async()=>{
            const link=fileShareLink(file.file_id,window.location.href,library.public_base_url); setMenu(null);
            setNotice(''); setError('');
            if (!link) { setError(text.linkUnavailable); return; }
            try { if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
              await navigator.clipboard.writeText(link); setNotice(text.copied);
            } catch { setDialog({type:'link',file});setValue(link); }
          }}>{text.copyLink}</button>
          {library.host_references && window.hashiWorkbench?.openSharedFileLocation ? <button type="button"
            onClick={()=>void perform(async()=>{
              const result=await window.hashiWorkbench.openSharedFileLocation(file.file_id);
              if(!result?.ok) throw new Error('fileshare_unavailable');
            })}>{text.showInFolder}</button> : null}
          <button type="button" onClick={()=>openDialog('rename',file)}>{text.rename}</button>
          {file.source==='reference' && library.host_references ? <button type="button" onClick={()=>openDialog('relocate',file)}>{text.relocate}</button> : null}
          <button type="button" onClick={()=>openDialog('remove',file)}>{text.remove}</button>
        </div> : null}
      </article>)}
    </div>
    {viewer ? <SharedFilePreview file={viewer} language={language} onClose={()=>{setViewer(null);
      const url=new URL(window.location.href);url.searchParams.delete('sharedFile');window.history.replaceState(window.history.state,'',url);}} /> : null}
    {dialog ? <FileShareDialog title={dialog.type==='agent' ? text.chooseAgent : dialog.type==='remove' ? text.remove : dialog.type==='rename' ? text.rename : dialog.type==='link' ? text.copyLink : text.addReference}
      text={text} onClose={()=>setDialog(null)} onSubmit={dialog.type==='link' ? undefined : ()=>void submitDialog()} busy={busy}
      submitDisabled={dialog.type==='rename' && !renamedFileShareName(dialog.file.name,value)}
      submitLabel={dialog.type==='remove' ? text.remove : dialog.type==='agent' ? text.toAgent : text.save}>
      {dialog.type==='remove' ? <p>{dialog.file.source==='reference' ? text.removeReference : text.removeUpload}</p>
        : dialog.type==='agent' ? <select autoFocus aria-label={text.chooseAgent} value={value} onChange={event=>setValue(event.target.value)}>
          <option value="">{text.chooseAgent}</option>{agents.map(agent=><option key={agent.id} value={agent.id}>{agent.displayName || agent.name || agent.id}</option>)}
        </select> : <label>{dialog.type==='rename' ? text.name : dialog.type==='link' ? text.copyLink : text.path}
          <span className={dialog.type==='rename' ? 'fileshare-rename-field' : undefined}>
            <input autoFocus value={value} readOnly={dialog.type==='link'} onChange={event=>setValue(event.target.value)} onFocus={event=>event.target.select()}
              aria-describedby={dialog.type==='rename' && splitFileShareName(dialog.file.name).extension ? 'fileshare-extension-hint' : undefined} />
            {dialog.type==='rename' && splitFileShareName(dialog.file.name).extension
              ? <span className="fileshare-extension" aria-hidden="true">{splitFileShareName(dialog.file.name).extension}</span> : null}
          </span>
        </label>}
      {dialog.type==='rename' && splitFileShareName(dialog.file.name).extension ? <p id="fileshare-extension-hint">{text.extensionKept}</p> : null}
      {dialog.type==='agent' ? <p>{text.agentDestination}</p> : null}
      {['reference','relocate'].includes(dialog.type) ? <p>{text.pathHint}</p> : null}
    </FileShareDialog> : null}
  </main>;
}
