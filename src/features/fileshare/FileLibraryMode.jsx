import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {FileShareDialog,SharedFilePreview} from './FileShareViews.jsx';
import {fileShareText} from './fileShareText.js';
import {fileLibraryText,fileLibraryFailureText} from './fileLibraryText.js';
import {LibraryFilters,LibrarySettings,LibraryDetails} from './FileLibraryControls.jsx';
import {FileLibraryPreviewPane} from './FileLibraryPreview.jsx';
import {FileLibraryPlayer,FileLibrarySource} from './FileLibraryMedia.jsx';
import {saveBlob,fetchSave} from './fileLibraryDownload.js';
import {shareRequest,shareMutation} from './fileShareClient.js';
import {allLibraryFiles,resumeLibraryUpload,runLibraryBatch} from './fileLibraryClient.js';
import {deviceFileCopies,saveDeviceFileCopy,removeDeviceFileCopy,releaseFileShareDeviceContent,updateDeviceFilePosition} from './fileLibraryOffline.js';
import {libraryQuery,libraryGroups,libraryLocatorLabel,splitLibraryDownloads} from './fileLibraryPolicy.js';
import {fileShareContentUrl,fileShareLink,formatFileBytes,FILESHARE_ID,FILESHARE_ZIP_MAX_FILES,FILESHARE_ZIP_MAX_BYTES} from '../../../shared/fileshare_contract.js';
import {splitFileShareName,renamedFileShareName} from './fileShareName.js';
import {startVisibleTaskPolling} from '../workbench-runtime/visiblePolling.js';
import './file-library.css';
function FileLibraryIcon({name}){
 const paths={files:<path d="M4 5h6l2 2h8v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z"/>,star:<path d="m12 4 2.4 5 5.6.8-4 3.9 1 5.5-5-2.7-5 2.7 1-5.5-4-3.9 5.6-.8Z"/>,
  clock:<><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></>,trash:<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>,
  incoming:<path d="M12 4v10m-4-4 4 4 4-4M5 18h14"/>,outgoing:<path d="M12 18V8m-4 4 4-4 4 4M5 6h14"/>,
  upload:<path d="M12 16V4m-4 4 4-4 4 4M5 18h14"/>,grid:<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>,list:<path d="M4 6h16M4 12h16M4 18h16"/>};
 return <svg className="file-library-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]||null}</svg>;
}
function useLibraryNarrowView(){const [narrow,setNarrow]=useState(()=>window.matchMedia('(max-width:1000px)').matches);useEffect(()=>{const query=window.matchMedia('(max-width:1000px)'),change=()=>setNarrow(query.matches);query.addEventListener('change',change);return()=>query.removeEventListener('change',change);},[]);return narrow;}
const defaults={view:'all',q:'',sort:'newest',offset:0,limit:60};
function viewPreferences(){try{const raw=JSON.parse(sessionStorage.getItem('workbench.file-library-view.v1')||'{}');return raw&&typeof raw==='object'?raw:{};}catch{return {};}}
const fieldName={kind:'type',agent_identity:'agent',connection_id:'source',content_status:'content',min_size:'sizeFrom',max_size:'sizeTo',min_duration:'durationFrom',max_duration:'durationTo'};

export function FileLibraryMode({initialLibrary,language='en',agents=[],connectionId,onBack,onSendToAgent,onSendToCanvas}) {
 const baseText=fileShareText(language),text=fileLibraryText(language),narrow=useLibraryNarrowView();
 const [expanded,setExpanded]=useState(false);
 const [brokenThumbs,setBrokenThumbs]=useState(()=>new Set());
 const [library,setLibrary]=useState(initialLibrary),[filters,setFilters]=useState(()=>({...defaults,...viewPreferences().filters}));
 const [query,setQuery]=useState(()=>viewPreferences().filters?.q||''),[layout,setLayout]=useState(()=>viewPreferences().layout||'list'),[group,setGroup]=useState(()=>viewPreferences().group||'none');
 const [selected,setSelected]=useState([]),[dialog,setDialog]=useState(null),[value,setValue]=useState(''),[secondary,setSecondary]=useState('');
 const [error,setError]=useState(''),[syncError,setSyncError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false);
 const reportDownloadFailure=failure=>setError(failure?.message&&failure.message!=='download_failed'?failure.message:baseText.downloadFailed);
 const saveFile=async file=>{try{await fetchSave(fileShareContentUrl(file.file_id,true),file.name);}catch(failure){reportDownloadFailure(failure);}};
 const saveBatch=async files=>{if(files.length===1)return saveFile(files[0]);try{await fetchSave('/api/fileshare/download','fileshare.zip',{method:'POST',body:new URLSearchParams({selection:JSON.stringify(files.map(file=>file.file_id))})});}catch{setError(baseText.downloadFailed);}};
 const [progress,setProgress]=useState(null),[batchResult,setBatchResult]=useState(null),[viewer,setViewer]=useState(null),[source,setSource]=useState(null);
 const [audio,setAudio]=useState(null),[queue,setQueue]=useState([]),[deviceFiles,setDeviceFiles]=useState([]);
 const [menu,setMenu]=useState(null),[dragging,setDragging]=useState(false);
 const input=useRef(null),resumeInput=useRef(null),mounted=useRef(true),sequence=useRef(0),request=useRef(null),upload=useRef(null),resume=useRef(null),root=useRef(null);
 const viewerScroll=useRef(null);
 const playbackWrites=useRef(new Map()),filterKey=JSON.stringify(filters),offline=library.device_offline===true;
 const pageCount=Math.max(1,Math.ceil((library.total||0)/60));
 const badge=name=>name==='all'?library.total??undefined:((name==='favorites'?Boolean(filters.favorite):!filters.favorite&&!filters.folder&&filters.view===name)?library.total:undefined);
 const applyFilters=next=>{setFilters({...next,offset:0,limit:60});setSelected([]);};
 const message=error=>error?.code==='fileshare_conflict'||error?.message==='fileshare_conflict'?baseText.conflict
  :error?.message==='fileshare_upload_input_unavailable'?text.inputUnavailable
  :error?.message==='fileshare_upload_mismatch'?text.mismatch
  :error?.message==='fileshare_device_limit'?text.offlineLimit
  :error?.message==='fileshare_device_unavailable'||error?.name==='QuotaExceededError'?text.offlineUnavailable
  :error?.message==='fileshare_too_large'?baseText.uploadLimit
  :error?.message==='fileshare_attachment_limit'?baseText.attachmentLimit
  :error?.partial?baseText.draftPending
  :error?.message==='fileshare_draft_offline'?baseText.draftOffline
  :error?.message==='fileshare_draft_stale'?baseText.draftStale
  :error?.message==='fileshare_draft_unavailable'?baseText.draftUnavailable
  :error?.message==='fileshare_draft_conflict'?baseText.draftConflict
  :error?.code==='fileshare_draft_staging_unknown'?baseText.draftStagingUnknown:fileLibraryFailureText(error?.code||error?.message,text,baseText);
 const refresh=useCallback(({invalidate=false,scopeKey=null}={})=>{
  const targetKey=scopeKey||filterKey;
  if(request.current&&!invalidate&&request.current.key===targetKey)return request.current.promise;
  request.current?.cancel();const epoch=++sequence.current,controller=new AbortController(),key=targetKey;
  let cancel;const cancelled=new Promise((_,reject)=>{cancel=(reason=new DOMException('Cancelled','AbortError'))=>{controller.abort(reason);reject(reason);};});
  const timer=setTimeout(()=>cancel(new DOMException('Deadline','TimeoutError')),30000),current={key,cancel};
  current.promise=(async()=>{
   try{
    const data=await Promise.race([shareRequest(libraryQuery(JSON.parse(key)),{signal:controller.signal}),cancelled]);
    if(mounted.current&&epoch===sequence.current){releaseFileShareDeviceContent();setLibrary(data);setSyncError('');setLoading(false);}
    return data;
   }catch(reason){
    if(mounted.current&&epoch===sequence.current&&reason.name!=='AbortError'){
     const saved=!reason.status||reason.status>=500?await deviceFileCopies({activate:true}).catch(()=>[]):[];
     if(saved.length&&epoch===sequence.current)setLibrary({library_version:1,device_offline:true,files:saved,folders:[],saved_views:[],agents:[],connections:[],settings:{},total:saved.length});
     setSyncError(reason.code?fileLibraryFailureText(reason.code,text,baseText):baseText.syncError);setLoading(false);
    }throw reason;
   }finally{clearTimeout(timer);if(request.current===current)request.current=null;}
  })();request.current=current;return current.promise;
 },[filterKey,baseText.syncError]);
 useEffect(()=>{
  setLoading(true);
  const cancel=()=>{sequence.current++;request.current?.cancel();request.current=null;};
  const visibility=()=>{if(document.visibilityState==='hidden')cancel();};
  document.addEventListener('visibilitychange',visibility);
  const stop=startVisibleTaskPolling(resumed=>refresh({invalidate:resumed}),10000);
  return()=>{stop();cancel();document.removeEventListener('visibilitychange',visibility);};
 },[refresh]);
  // Switching the active instance has to reload at once: the server injects the
  // connection into the query, so the filter key never changes on its own and the
  // ten second poll would otherwise leave the previous instance on screen.
  const scopedTo=useRef(connectionId),scopeEpoch=useRef(0);
  useEffect(()=>{
    if(scopedTo.current===connectionId)return;
    scopedTo.current=connectionId;scopeEpoch.current+=1;
    const next={...filters,offset:0};
    // A dialog opened against the instance we are leaving still holds that
    // instance's file snapshot, and a select-all answered after the switch
    // would repaint its rows; drop both, while operations already submitted
    // keep their own completion semantics.
    // Drop the rows as well: until the new instance answers (or fails) nothing of
    // the old list may stay on screen to be selected or batch-acted on.
    setSelected([]);setDialog(null);setLibrary({...initialLibrary,files:[],total:0});setLoading(true);setFilters(next);
    void refresh({invalidate:true,scopeKey:JSON.stringify(next)}).catch(()=>{});
  },[connectionId,filters,initialLibrary,refresh]);
 useEffect(()=>{mounted.current=true;void deviceFileCopies().then(setDeviceFiles).catch(()=>{});
  // Uploads are server-durable; unmounting the page must not cancel them.
  return()=>{mounted.current=false;releaseFileShareDeviceContent();};},[]);
 useEffect(()=>{const timer=setTimeout(()=>{if(query!==filters.q){setFilters(current=>({...current,q:query,offset:0}));setSelected([]);}},300);return()=>clearTimeout(timer);},[query,filters.q]);
 useEffect(()=>{try{sessionStorage.setItem('workbench.file-library-view.v1',JSON.stringify({filters,layout,group}));}catch{}},[filterKey,layout,group]);
 useEffect(()=>{
  const id=new URLSearchParams(window.location.search).get('sharedFile');if(!FILESHARE_ID.test(String(id)))return;
  let live=true;
  const open=file=>{if(!live||file.trashed_at)return;const url=new URL(window.location.href);url.searchParams.delete('sharedFile');window.history.replaceState(window.history.state,'',url);openFile(file);};
  const local=library.files?.find(file=>file.file_id===id);if(local)open(local);else if(!offline)void shareRequest('/files/'+id).then(data=>open(data.file)).catch(()=>{if(live)setError(baseText.missing);});
  return()=>{live=false;};
 },[library.files,offline]);
 const files=useMemo(()=>offline?(library.files||[]).filter(file=>!filters.q||filters.q.toLocaleLowerCase().split(/\s+/u).every(token=>[file.name,file.original_name,file.notes,...file.tags||[],...(file.device_segments||[]).map(row=>row.text)].join(' ').toLocaleLowerCase().includes(token))):library.files||[],[library.files,offline,filters.q]);
 const groups=useMemo(()=>libraryGroups(files,group),[files,group]);
 const patchFile=file=>{setLibrary(previous=>({...previous,files:previous.files.map(row=>row.file_id===file.file_id?{...row,...file}:row)}));setSelected(previous=>previous.map(row=>row.file_id===file.file_id?{...row,...file}:row));};
 async function perform(action,success=baseText.done,{close=true}={}) {
  if(busy)return;setMenu(null);setBusy(true);setError('');setNotice('');
  try{const result=await action();if(mounted.current){if(result?.file)patchFile(result.file);if(success)setNotice(success);if(close)setDialog(null);await refresh({invalidate:true}).catch(()=>{});}return result;}
  catch(reason){if(mounted.current)setError(message(reason));return null;}
  finally{if(mounted.current)setBusy(false);}
 }
 const mutate=(file,route,method,body={},success)=>perform(()=>shareMutation('/files/'+file.file_id+route,method,{expected_revision:file.revision,...body}),success);
 async function position(file,seconds) {
  if(!Number.isFinite(seconds)||!mounted.current)return;
  if(offline){void updateDeviceFilePosition(file.file_id,seconds).catch(()=>{});return;}
  const queued=playbackWrites.current.get(file.file_id);if(queued){queued.next=seconds;return;}
  const token={next:seconds};playbackWrites.current.set(file.file_id,token);
  try{
   while(token.next!==null&&mounted.current){
    const value=token.next;token.next=null;
    const latest=(await shareRequest('/files/'+file.file_id)).file;if(latest.trashed_at)return;
    const data=await shareMutation('/files/'+file.file_id+'/metadata','PATCH',{expected_revision:latest.revision,expected_activity_revision:latest.activity_revision||0,playback_position:value,last_viewed_at:new Date().toISOString()});
    if(mounted.current)patchFile(data.file);
   }
  }catch{/* Playback remains usable when progress cannot be saved. */}
  finally{if(playbackWrites.current.get(file.file_id)===token)playbackWrites.current.delete(file.file_id);}
 }
 function closePreview(){const node=root.current,saved=viewerScroll.current;setViewer(null);setExpanded(false);requestAnimationFrame(()=>{if(mounted.current&&root.current===node&&saved){node.scrollTop=saved.root;if(document.scrollingElement)document.scrollingElement.scrollTop=saved.document;}});}
 function openFile(file,locator) {
  if(!file.available||file.trashed_at)return;
  if(file.preview_kind==='audio'){setQueue([]);setAudio({file,start:locator?.start??file.playback_position??0,play:Boolean(locator)});}
  else {viewerScroll.current={root:root.current?.scrollTop||0,document:document.scrollingElement?.scrollTop||0};setExpanded(false);setViewer({file,locator});}
  if(!offline)void position(file,file.playback_position||0);
 }
 async function sendUploads(items,saved) {
  if(upload.current||!items.length||offline)return;
  const controller=new AbortController();upload.current={controller,id:saved?.id||null};
  setError('');setNotice('');const failures=[];
  try{
   for(const file of items) {
    try {
     if(file.size>library.limits.file_bytes)throw new Error('fileshare_too_large');
     setProgress({name:file.name,loaded:0,total:file.size,id:saved?.id});
     await resumeLibraryUpload(file,{resume:saved,signal:controller.signal,onIntent:intent=>{upload.current.id=intent.id;},
      onProgress:(loaded,total,id)=>{if(upload.current)upload.current.id=id;if(mounted.current)setProgress({name:file.name,loaded,total,id});}});
     if(mounted.current)await refresh({invalidate:true}).catch(()=>{});
    } catch(reason) {
     if(reason.name==='AbortError')throw reason;
     failures.push(reason);
    }
   }
   if(failures.length) {
    const detail=message(failures[0]);
    if(mounted.current)setError(items.length===1?detail:`${failures.length}/${items.length}: ${detail}`);
   } else if(mounted.current)setNotice(baseText.done);
  }catch(reason){if(mounted.current)setError(reason.name==='AbortError'?text.pausedUpload:message(reason));}
  finally{upload.current=null;if(mounted.current){setProgress(null);void refresh({invalidate:true}).catch(()=>{});}}
 }
 async function cancelUpload(id) {
  if(id&&upload.current?.id===id)upload.current.controller.abort();
  if(id)await perform(()=>shareMutation('/uploads/'+id,'DELETE',{}),baseText.done,{close:false});
 }
 async function hostFiles(items) {
  if(offline)return;const native=window.hashiWorkbench,picker=items?native?.referenceDroppedSharedFiles:native?.selectSharedFiles;
  if(!picker){setDialog({type:'reference'});setValue('');return;}
  await perform(async()=>{const result=await picker(items||{title:baseText.addReference});if(result?.cancelled)return;if(!result?.ok)throw new Error(result?.error_code||'fileshare_unavailable');
   const failures=[];for(const path of result.paths||[]){try{await shareMutation('/references','POST',{path});}catch(error){failures.push(error);}}
   if(result.rejected?.length)setError(`${result.rejected.length} × ${baseText.missing}`);
   if(failures.length)throw failures[0];});
 }
 // Dropped files preserve host paths when the native drop API is available;
 // otherwise they upload. The persistence choice is capability-driven, never silent.
 const receiveFiles=items=>{const list=[...items].filter(file=>file instanceof File);if(library.host_references&&window.hashiWorkbench?.referenceDroppedSharedFiles)void hostFiles(list);else void sendUploads(list);};
 const openDialog=(type,file)=>{setMenu(null);setDialog({type,file});setValue(type==='rename'?splitFileShareName(file.name).basename:'');setSecondary('');};
 async function batch(action,change,items=selected) {
  if(!items.length||offline)return;
  setBatchResult(null);
  await perform(async()=>{const results=await runLibraryBatch(items,action,change,{onProgress:(loaded,total)=>setProgress({name:text.batch,loaded,total})});setBatchResult({action,change,results,files:items});setSelected([]);setProgress(null);return {};},'',{close:true});
 }
 async function submitDialog(){
  const file=dialog.file;
  if(dialog.type==='agent')return perform(()=>onSendToAgent(dialog.files||file,value),baseText.agentDone);
  if(dialog.type==='trash')return file?mutate(file,'','DELETE'):batch('trash',{});
  if(dialog.type==='purge')return mutate(file,'/permanent','DELETE',{confirm:file.file_id});
  if(dialog.type==='reference')return perform(()=>shareMutation('/references','POST',{path:value}));
  if(dialog.type==='relocate')return mutate(file,'','PATCH',{path:value});
  if(dialog.type==='rename'){const name=renamedFileShareName(file.name,value);if(name)return mutate(file,'','PATCH',{name});return;}
  if(dialog.type==='folder')return perform(()=>shareMutation('/library/folders','POST',{...(dialog.folder?{id:dialog.folder.id}:{}),expected_revision:dialog.folder?.revision||0,name:value,parent:secondary||null}));
  if(dialog.type==='view')return perform(()=>shareMutation('/library/views','POST',{expected_revision:0,name:value,filters:{...filters,offset:0}}));
  if(dialog.type==='batchFolder')return batch('organize',{add_folders:secondary?[secondary]:[]});
  if(dialog.type==='batchTags')return batch('organize',{add_tags:value.split(',').map(row=>row.trim()).filter(Boolean)});
 }
 async function deviceCopy(file,remove=false) {
  setMenu(null);setError('');try{if(remove)await removeDeviceFileCopy(file.file_id);else await saveDeviceFileCopy(file);setDeviceFiles(await deviceFileCopies());setNotice(remove?baseText.done:text.copiedOffline);
   if(offline){const saved=await deviceFileCopies({activate:true});setLibrary(previous=>({...previous,files:saved,total:saved.length}));}}
  catch(reason){setError(message(reason));}
 }
 function applySearch(){
  if(query!==filters.q)applyFilters({...filters,q:query});
 }
 const chipLabel=(key,value)=>{
  if(key==='agent_identity')return (Array.isArray(value)?value:[value]).map(id=>(library.agents||[]).find(agent=>agent.id===id)?.name||id).join(', ');
  if(key==='connection_id')return (Array.isArray(value)?value:[value]).map(id=>(library.connections||[]).find(row=>row.id===id)?.name||id).join(', ');
  if(key==='from'||key==='to')return new Date(value).toLocaleDateString(language);
  if(key==='favorite')return text.favorites;
  return (Array.isArray(value)?value:[value]).map(row=>text.kinds[row]||text[row]||String(row)).join(', ');
 };
 const view=(name,folder)=>applyFilters({...filters,view:name==='trash'?'trash':name==='recent'?'recent':'all',favorite:name==='favorites'?true:undefined,folder});
 return <main ref={root} className={'fileshare-mode file-library-mode'+(dragging?' is-dragging':'')} data-testid="fileshare-mode"
  onDragOver={event=>{if(!offline&&event.dataTransfer.types.includes('Files')){event.preventDefault();setDragging(true);}}}
  onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget))setDragging(false);}}
  onDrop={event=>{event.preventDefault();setDragging(false);receiveFiles(event.dataTransfer.files);}}
  onPaste={event=>{if(!offline&&!['INPUT','TEXTAREA'].includes(event.target.tagName)&&event.clipboardData.files.length){event.preventDefault();void sendUploads([...event.clipboardData.files]);}}}>
  <header className="file-library-header"><div className="file-library-heading-main">
   <button type="button" className="file-library-back" data-ui-variant="quiet" aria-label={baseText.back} onClick={onBack}>‹</button>
   <div className="fileshare-title-row file-library-heading-copy"><h1>{baseText.title}</h1></div></div>
   <div className="fileshare-primary-actions">
    <button type="button" data-ui-variant="primary" onClick={()=>input.current.click()} disabled={offline||Boolean(progress)}>{baseText.upload}</button>
    {library.host_references?<button type="button" className="file-library-host-action" disabled={offline||busy} onClick={()=>void hostFiles()}>{baseText.addReference}</button>:null}
    <button type="button" className="fileshare-icon-button" data-ui-variant="quiet" aria-label={baseText.refresh} title={baseText.refresh} onClick={()=>void refresh({invalidate:true}).catch(()=>{})}>⟳</button>
   </div></header>
  <input ref={input} type="file" hidden multiple onChange={async event=>{const node=event.currentTarget;try{await sendUploads([...node.files]);}finally{node.value='';}}}/>
  <input ref={resumeInput} type="file" hidden onChange={async event=>{const node=event.currentTarget;try{if(node.files[0])await sendUploads([node.files[0]],resume.current);}finally{node.value='';}}}/>
  {offline?<p role="status">{text.offlineHint}</p>:null}
  {syncError?<p role="alert" data-testid="fileshare-sync-error">{syncError}</p>:null}
  {error?<p role="alert" data-testid="fileshare-operation-error">{error}</p>:null}{notice?<p role="status">{notice}</p>:null}
  {progress?<div className="fileshare-progress" role="status"><span>{progress.name}</span><progress max={progress.total||1} value={progress.loaded}/><span>{formatFileBytes(progress.loaded)} / {formatFileBytes(progress.total)}</span>
   {upload.current?<button type="button" onClick={()=>void cancelUpload(upload.current?.id)}>{baseText.cancel}</button>:null}</div>:null}
  <div className={"file-library-layout"+(viewer&&!narrow&&!expanded?" has-preview":"")}>
   <nav className="file-library-sidebar" aria-label={baseText.title}>
    <div className="file-library-nav-group"><h2>{text.browse}</h2>
     {[['all','files'],['favorites','star'],['recent','clock'],['trash','trash']].map(([name,icon])=><button key={name} type="button" className="file-library-nav-item" aria-label={text[name]}
      aria-current={name==='favorites'?Boolean(filters.favorite)||undefined:!filters.favorite&&!filters.folder&&filters.view===name||undefined} onClick={()=>view(name)}>
      <FileLibraryIcon name={icon}/><span className="file-library-nav-label">{text[name]}</span>{badge(name)?<span className="file-library-nav-count" aria-hidden="true">{badge(name)}</span>:null}</button>)}
    </div>
    <div className="file-library-nav-group"><h2>{text.sourceGroup}</h2>
     {[['received','incoming'],['sent','outgoing'],['manual','upload']].map(([direction,icon])=><button key={direction} type="button" className="file-library-nav-item" aria-label={text[direction]}
      aria-current={Array.isArray(filters.direction)&&filters.direction.length===1&&filters.direction[0]===direction?true:undefined}
      onClick={()=>applyFilters({...filters,view:'all',direction:[direction],favorite:undefined,folder:undefined})}>
      <FileLibraryIcon name={icon}/><span className="file-library-nav-label">{text[direction]}</span></button>)}
    </div>
    <details className="file-library-nav-group file-library-nav-folders" open><summary>{text.folders}</summary>
     {(library.folders||[]).map(folder=><div key={folder.id} className="file-library-folder" style={{paddingInlineStart:folder.parent?12:0}}>
      <button type="button" aria-current={filters.folder===folder.id||undefined} onClick={()=>view('all',folder.id)}>{folder.name}</button>
      <button type="button" disabled={offline||busy} aria-label={text.editFolder+': '+folder.name} onClick={()=>{setDialog({type:'folder',folder});setValue(folder.name);setSecondary(folder.parent||'');}}>✎</button>
      <button type="button" disabled={offline||busy} aria-label={text.removeFolder+': '+folder.name} onClick={()=>void perform(()=>shareMutation('/library/folders','POST',{id:folder.id,expected_revision:folder.revision,remove:true}))}>×</button></div>)}
     <button type="button" className="file-library-nav-item file-library-nav-folder-new" disabled={offline} onClick={()=>openDialog('folder')}>＋ {text.newFolder}</button>
    </details>
    <details className="file-library-nav-group file-library-nav-views" open><summary>{text.savedViews}</summary>
     {(library.saved_views||[]).map(saved=><div key={saved.id} className="file-library-folder">
      <button type="button" onClick={()=>{setQuery(saved.filters.q||'');applyFilters(saved.filters);}}>{saved.name}</button>
      <button type="button" disabled={offline||busy} aria-label={text.removeView+': '+saved.name} onClick={()=>void perform(()=>shareMutation('/library/views','POST',{id:saved.id,expected_revision:saved.revision,remove:true}))}>×</button></div>)}
    </details>
    {library.storage?<div className="file-library-storage">
     <div className="file-library-storage-copy"><span>{text.storage}</span><small>{formatFileBytes(library.storage.managed_bytes)} / {formatFileBytes(library.limits?.storage_bytes||0)}</small></div>
     <progress max={library.limits?.storage_bytes||1} value={library.storage.managed_bytes||0} aria-label={text.storage}/></div>:null}
    <small className="file-library-device-size">{text.offlineSize}: {formatFileBytes(deviceFiles.reduce((sum,file)=>sum+file.size,0))}</small>
   </nav>
   <section className="file-library-results" aria-label={text.all}>
    <div className="fileshare-toolbar file-library-toolbar">
     <input type="search" className="file-library-search-input" aria-label={baseText.search} placeholder={text.searchHelp} value={query}
      onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();applySearch();}}}/>
     <div className="file-library-toolbar-actions">
     <select className="file-library-agent-filter" aria-label={text.agent}
      value={Array.isArray(filters.agent_identity)&&filters.agent_identity.length===1?filters.agent_identity[0]:''}
      onChange={event=>{const next={...filters};if(event.target.value)next.agent_identity=[event.target.value];else delete next.agent_identity;applyFilters(next);}}>
      <option value="">{text.allAgents}</option>
      {(library.agents||[]).map(agent=><option key={agent.id} value={agent.id}>{agent.name}</option>)}
     </select>
     <select className="file-library-direction-filter" aria-label={text.direction}
      value={Array.isArray(filters.direction)&&filters.direction.length===1?filters.direction[0]:''}
      onChange={event=>{const next={...filters};if(event.target.value)next.direction=[event.target.value];else delete next.direction;applyFilters(next);}}>
      <option value="">{text.allSources}</option>
      <option value="received">{text.received}</option>
      <option value="manual">{text.manual}</option>
      <option value="sent">{text.sent}</option>
     </select>
     <button type="button" data-ui-variant="quiet" onClick={()=>setDialog({type:'filters'})}>{text.filters}</button>
     <select aria-label={baseText.newest} value={filters.sort||'newest'} onChange={event=>applyFilters({...filters,sort:event.target.value})}>{['newest','oldest','name','size','duration','viewed'].map(key=><option key={key} value={key}>{text[key]||baseText[key]}</option>)}</select>
     <label className="file-library-group-select">{text.group}<select value={group} onChange={event=>setGroup(event.target.value)}>{['none','date','agent','kind'].map(key=><option key={key} value={key}>{key==='kind'?text.type:text[key]}</option>)}</select></label>
     <div className="file-library-layout-toggle" role="group" aria-label={text.view}>
      <button type="button" aria-pressed={layout==='grid'} aria-label={text.grid} title={text.grid} onClick={()=>setLayout('grid')}><FileLibraryIcon name="grid"/></button>
      <button type="button" aria-pressed={layout==='list'} aria-label={text.list} title={text.list} onClick={()=>setLayout('list')}><FileLibraryIcon name="list"/></button></div>
     </div>
    </div>
    <div className="file-library-chips">{Object.entries(filters).filter(([key,value])=>!['offset','limit','sort','view','q'].includes(key)&&value!==undefined&&value!==false).map(([key,value])=><button type="button" key={key}
     onClick={()=>{const next={...filters};delete next[key];applyFilters(next);}}>{text[fieldName[key]||key]||text.filters}: {chipLabel(key,value)} ×</button>)}
     {filters.q?<button type="button" onClick={()=>{setQuery('');applyFilters({...filters,q:''});}}>{filters.q} ×</button>:null}
    </div>
    <p className="file-library-result-count" aria-live="polite">{files.length} {text.count}{!offline&&(library.total||0)>files.length?' · '+text.libraryCount+' '+library.total:''}</p>
    {library.search_complete===false?<p role="status">{text.searchIncomplete}</p>:null}
    {selected.length?<div className="fileshare-selection-bar">
     <strong>{selected.length} {baseText.selected}</strong><button type="button" onClick={()=>setSelected([])}>{baseText.clear}</button>
     {!offline?<button type="button" disabled={busy} onClick={()=>{const epoch=scopeEpoch.current;void perform(async()=>{const all=await allLibraryFiles(filters);if(epoch===scopeEpoch.current)setSelected(all);},'',{close:false});}}>{text.selectFiltered}</button>:null}
     <button type="button" disabled={!selected.some(file=>file.available)} onClick={()=>setDialog({type:'downloads',batches:splitLibraryDownloads(selected.filter(file=>file.available),FILESHARE_ZIP_MAX_FILES,FILESHARE_ZIP_MAX_BYTES)})}>{baseText.downloadSelected}</button>
     <button type="button" disabled={offline||busy} onClick={()=>void batch('organize',{favorite:true})}>{text.favorite}</button>
     {filters.folder?<button type="button" disabled={offline||busy} onClick={()=>void batch("organize",{remove_folders:[filters.folder]})}>{text.removeFromFolder}</button>:null}
     <button type="button" disabled={offline||busy} onClick={()=>openDialog('batchFolder')}>{text.folders}</button><button type="button" disabled={offline||busy} onClick={()=>openDialog('batchTags')}>{text.tag}</button>
     <button type="button" disabled={offline||!onSendToAgent||!agents.length||!selected.some(file=>file.available)} onClick={()=>{setValue('');setDialog({type:'agent',files:selected.filter(file=>file.available)});}}>{baseText.toAgent}</button>
     <button type="button" disabled={!onSendToCanvas||!selected.some(file=>file.available)} onClick={()=>void perform(()=>onSendToCanvas(selected.filter(file=>file.available)),baseText.canvasDone)}>{baseText.toCanvas}</button>
     <button type="button" disabled={offline||busy} onClick={()=>filters.view==='trash'?void batch('restore',{}):openDialog('trash')}>{filters.view==='trash'?text.restore:text.trash}</button>
     <button type="button" disabled={!selected.some(file=>file.preview_kind==='audio'&&file.available)} onClick={()=>{const list=selected.filter(file=>file.preview_kind==='audio'&&file.available);setQueue(list.slice(1));setAudio({file:list[0],start:0,play:true});}}>{text.queue}</button>
    </div>:null}
    {batchResult?<section className="file-library-batch-result" aria-label={text.batchResult}><p>{text.succeeded}: {batchResult.results.filter(row=>row.ok).length} · {text.errors}: {batchResult.results.filter(row=>!row.ok).length}</p>
     <ul>{batchResult.results.filter(row=>!row.ok).slice(0,100).map(row=><li key={row.id}>{batchResult.files.find(file=>file.file_id===row.id)?.name||baseText.name}: {row.uncertain?text.unknown:row.error_code==='fileshare_conflict'?baseText.conflict:row.error_code==='fileshare_not_found'?baseText.missing:baseText.error}</li>)}</ul>
     {batchResult.results.some(row=>row.uncertain)?<p role="alert">{text.unknown}</p>:null}
     {batchResult.results.some(row=>!row.ok&&!row.uncertain)?<button type="button" disabled={busy||offline} onClick={()=>void batch(batchResult.action,batchResult.change,batchResult.files.filter(file=>batchResult.results.some(row=>row.id===file.file_id&&!row.ok&&!row.uncertain)))}>{text.retryFailed}</button>:null}</section>:null}
    {loading?<p role="status">{baseText.loading}</p>:null}
    {!loading&&!files.length?<p className="file-library-empty">{filters.q?baseText.noMatch:baseText.empty}</p>:null}
    {layout==='list'&&files.length?<div className="file-library-list-header" role="row">
     <label className="file-library-select-target" title={text.selectAllPage}>
      <input type="checkbox" aria-label={text.selectPage}
       checked={files.length>0&&files.every(file=>selected.some(row=>row.file_id===file.file_id))}
       onChange={event=>setSelected(previous=>event.target.checked
        ?[...previous.filter(row=>!files.some(file=>file.file_id===row.file_id)),...files]
        :previous.filter(row=>!files.some(file=>file.file_id===row.file_id)))}/>
     </label>
     <span className="file-library-col-name">{text.colName}</span>
     <span className="file-library-col-source">{text.source}</span>
     <span className="file-library-col-size">{text.colSize}</span>
     <span className="file-library-col-date">{text.date}</span>
     <span className="file-library-col-actions">{text.colActions}</span>
    </div>:null}
    {groups.map(section=><section key={section.key} className="file-library-group">{section.key?<h2>{text.kinds[section.key]||text[section.key]||section.key}</h2>:null}
     <div className={'fileshare-grid file-library-files is-'+layout}>{section.files.map(file=>{const origin=file.origins?.[0];const sourceLabel=origin?.agent_name?(origin.direction==='sent'?text.toAgent+' '+origin.agent_name:text.fromAgent+' '+origin.agent_name):text.manual;return <article key={file.file_id} data-file-id={file.file_id} className={'fileshare-file'+(selected.some(row=>row.file_id===file.file_id)?' is-selected':'')}
      onContextMenu={event=>{event.preventDefault();setMenu(file.file_id);}}>
      <label className="file-library-select-target file-library-row-check"><input type="checkbox" aria-label={baseText.select+': '+file.name} checked={selected.some(row=>row.file_id===file.file_id)} onChange={event=>setSelected(previous=>event.target.checked?[...previous,file]:previous.filter(row=>row.file_id!==file.file_id))}/></label>
      <div className="fileshare-file-heading">
       <button type="button" disabled={offline||Boolean(file.trashed_at)} aria-label={(file.favorite?text.unfavorite:text.favorite)+': '+file.name} onClick={()=>void mutate(file,'/metadata','PATCH',{favorite:!file.favorite})}>{file.favorite?'★':'☆'}</button>
       <button type="button" aria-label={baseText.actions+': '+file.name} aria-expanded={menu===file.file_id} onClick={()=>setMenu(current=>current===file.file_id?null:file.file_id)}>⋯</button></div>
      <button type="button" className="fileshare-preview-button" disabled={!file.available||Boolean(file.trashed_at)} onClick={()=>openFile(file)}>
       {file.preview_kind==='image'&&file.available&&!offline&&!brokenThumbs.has(file.file_id)?<img className="fileshare-file-thumb" loading="lazy" decoding="async" alt="" src={'/api/fileshare/files/'+file.file_id+'/thumbnail'} onError={()=>setBrokenThumbs(current=>{const next=new Set(current);next.add(file.file_id);return next;})}/>:<span className="fileshare-file-icon" aria-hidden="true">{file.preview_kind==='audio'?'♫':file.preview_kind==='video'?'▷':'▤'}</span>}
       <strong dir="auto" title={file.name}>{file.name}</strong></button>
      <div className="file-library-file-meta">
      <small className="file-library-file-size">{formatFileBytes(file.size)}{file.duration_ms?' · '+libraryLocatorLabel({kind:'time',start:file.duration_ms/1000}):''}</small>
      {file.original_name&&file.original_name!==file.name?<small className="file-library-file-original">{text.original}: {file.original_name}</small>:null}
      {(file.origins||[]).length>1?<small className="file-library-file-provenance">{text.provenance}: {file.origins.length}</small>:null}
      <time dateTime={file.event_at||file.created_at} title={file.event_at||file.created_at}>{new Date(file.event_at||file.created_at).toLocaleString(language,{timeZoneName:'short'})}</time>
      <small className={'file-library-file-source'+(origin?.direction==='sent'?' is-sent':origin?.direction==='received'?' is-received':'')} title={sourceLabel}>{sourceLabel}</small>
      </div>
      {file.available&&!file.trashed_at?<a href={fileShareContentUrl(file.file_id,true)} download={file.name} onClick={event=>{if(/^blob:/.test(event.currentTarget.getAttribute('href')||''))return;event.preventDefault();void saveFile(file);}}>{baseText.download}</a>:null}
      {(file.matches||[]).slice(0,3).map((hit,index)=><button key={index} type="button" className="file-library-hit" onClick={()=>openFile(file,hit.locator)} disabled={!file.available}>
       <span>{text.location} {libraryLocatorLabel(hit.locator)}</span><q>{hit.text}</q></button>)}
      {menu===file.file_id?<div className="fileshare-actions" onKeyDown={event=>{if(event.key==='Escape')setMenu(null);}}>
       <button type="button" onClick={()=>openDialog('details',file)}>{text.details}</button>
       {!file.trashed_at?<><button type="button" disabled={!file.available||offline||!onSendToAgent||!agents.length} onClick={()=>openDialog('agent',file)}>{baseText.toAgent}</button>
        <button type="button" disabled={!file.available||!onSendToCanvas} onClick={()=>void perform(()=>onSendToCanvas(file),baseText.canvasDone)}>{baseText.toCanvas}</button>
        <button type="button" disabled={offline} onClick={()=>openDialog('rename',file)}>{baseText.rename}</button>
        {file.source==='reference'&&library.host_references?<><button type="button" onClick={()=>openDialog('relocate',file)}>{baseText.relocate}</button><button type="button" disabled={offline||!file.available} onClick={()=>void mutate(file,'/save-copy','POST')}>{text.saveCopy}</button></>:null}
        <button type="button" disabled={offline} onClick={()=>void mutate(file,'/retry-index','POST')}>{text.pending}</button>
        <button type="button" disabled={!deviceFiles.some(row=>row.file_id===file.file_id)&&(offline||!file.available)} onClick={()=>void deviceCopy(file,deviceFiles.some(row=>row.file_id===file.file_id))}>{deviceFiles.some(row=>row.file_id===file.file_id)?text.removeOffline:text.saveOffline}</button>
        <button type="button" onClick={async()=>{const link=fileShareLink(file.file_id,window.location.href,library.public_base_url);if(!link){setError(baseText.linkUnavailable);return;}try{await navigator.clipboard.writeText(link);setNotice(baseText.copied);}catch{setValue(link);setDialog({type:'link',file});}}}>{baseText.copyLink}</button>
        <button type="button" disabled={offline} onClick={()=>openDialog('trash',file)}>{text.trash}</button></>:
       <><button type="button" disabled={offline} onClick={()=>void mutate(file,'/restore','POST')}>{text.restore}</button><button type="button" disabled={offline} onClick={()=>openDialog('purge',file)}>{text.purge}</button></>}
      </div>:null}
     </article>;})}</div></section>)}
    {!offline&&pageCount>1?<nav className="file-library-pagination" aria-label={baseText.previewPage}><button type="button" disabled={!filters.offset||loading} onClick={()=>setFilters(current=>({...current,offset:Math.max(0,current.offset-60)}))}>{text.previous}</button>
     <span>{Math.floor((filters.offset||0)/60)+1} / {pageCount}</span><button type="button" disabled={library.next_offset===null||library.next_offset===undefined||loading} onClick={()=>setFilters(current=>({...current,offset:library.next_offset}))}>{text.next}</button></nav>:null}
    {(library.uploads||[]).length?<section><h2>{text.uploads}</h2><p>{text.resumeHint}</p>{library.uploads.map(row=><div className="file-library-upload" key={row.id}><span>{row.name} · {formatFileBytes(row.offset)} / {formatFileBytes(row.size)}</span>
     <button type="button" disabled={offline||Boolean(upload.current)} onClick={()=>{resume.current=row;resumeInput.current.click();}}>{text.resume}</button><button type="button" disabled={offline||busy} onClick={()=>void cancelUpload(row.id)}>{text.cancelUpload}</button></div>)}</section>:null}
   </section>
   {viewer&&!narrow&&!expanded?<FileLibraryPreviewPane viewer={viewer} text={text} baseText={baseText} language={language} offline={offline} onClose={closePreview} onExpand={()=>setExpanded(true)} onDetails={()=>openDialog("details",library.files.find(row=>row.file_id===viewer.file.file_id)||viewer.file)} onPosition={position} onSeek={locator=>openFile(viewer.file,locator)}/>:null}
  </div>
  {audio?<FileLibraryPlayer request={audio} text={text} baseText={baseText} onPosition={position} onClose={()=>{setAudio(null);setQueue([]);}} onEnded={()=>{if(queue.length){setAudio({file:queue[0],start:0,play:true});setQueue(current=>current.slice(1));}}}/>:null}
  {viewer&&(narrow||expanded)?<SharedFilePreview file={viewer.file} language={language} initialLocator={viewer.locator} onClose={closePreview}
   mediaPreview={viewer.file.preview_kind==='video'?<FileLibraryPlayer video request={{file:viewer.file,start:viewer.locator?.start??viewer.file.playback_position??0,play:false}} text={text} onPosition={position}/>:null}/>:null}
  {dialog?.type==='filters'?<LibraryFilters filters={filters} library={library} text={text} baseText={baseText} onClose={()=>setDialog(null)} onApply={next=>{setQuery(next.q||'');applyFilters(next);setDialog(null);}}/>:null}
  {dialog?.type==='settings'?<LibrarySettings library={library} text={text} baseText={baseText} busy={busy} onClose={()=>setDialog(null)} onSave={(change,revision)=>void perform(()=>shareMutation('/library/settings','PATCH',{change,expected_revision:revision}))}/>:null}
  {dialog?.type==='details'?<LibraryDetails file={dialog.file} folders={library.folders||[]} text={text} baseText={baseText} language={language} busy={busy} readOnly={offline||Boolean(dialog.file.trashed_at)}
   offline={offline} onMatch={locator=>{openFile(dialog.file,locator);setDialog(null);}} onClose={()=>setDialog(null)} onSave={body=>void mutate(dialog.file,'/metadata','PATCH',body)} onSource={origin=>{setSource({file:dialog.file,origin});setDialog(null);}}/>:null}
  {source?<FileLibrarySource {...source} text={text} baseText={baseText} language={language} onClose={()=>setSource(null)}/>:null}
  {dialog&&!['filters','settings','details'].includes(dialog.type)?<FileShareDialog title={dialog.type==='downloads'?baseText.downloadSelected:dialog.type==='agent'?baseText.chooseAgent:dialog.type==='trash'?text.trash:dialog.type==='purge'?text.purge:dialog.type==='folder'?text.newFolder:dialog.type==='view'?text.saveView:dialog.type==='batchFolder'?text.folders:dialog.type==='batchTags'?text.tag:dialog.type==='link'?baseText.copyLink:dialog.type==='reference'?baseText.addReference:dialog.type==='relocate'?baseText.relocate:baseText.rename}
   text={baseText} busy={busy} onClose={()=>setDialog(null)} onSubmit={['downloads','link'].includes(dialog.type)?undefined:()=>void submitDialog()}
   submitDisabled={['agent','folder','view','rename'].includes(dialog.type)&&!value.trim()}>
   {dialog.type==='trash'?<><p>{text.trashConfirm}</p><p>{dialog.file?dialog.file.name:selected.length+' '+text.count}</p></>:dialog.type==='purge'?<><p>{text.purgeConfirm}</p><strong>{dialog.file.name}</strong><p>{formatFileBytes(dialog.file.size)}</p></>:
    dialog.type==='downloads'?dialog.batches.map((batch,index)=><p key={index}><button type="button" onClick={()=>offline?batch.forEach(file=>void saveFile(file)):void saveBatch(batch)}>{index+1}. {batch.length===1?batch[0].name:batch.length+' '+text.count} · {formatFileBytes(batch.reduce((sum,file)=>sum+file.size,0))}</button></p>):
    dialog.type==='agent'?<><select aria-label={baseText.chooseAgent} value={value} onChange={event=>setValue(event.target.value)}><option value="">{baseText.chooseAgent}</option>{agents.map(agent=><option key={agent.id} value={agent.id}>{agent.displayName||agent.name||agent.id}</option>)}</select><p>{baseText.agentDestination}</p></>:
    <>{dialog.type!=='batchFolder'?<label>{dialog.type==='rename'?text.newName:dialog.type==='batchTags'?text.tag:dialog.type==='reference'||dialog.type==='relocate'?baseText.path:baseText.name}
     <input autoFocus value={value} readOnly={dialog.type==='link'} onChange={event=>setValue(event.target.value)}/>{dialog.type==='rename'?<small>{splitFileShareName(dialog.file.name).extension} · {baseText.extensionKept}</small>:null}</label>:null}
     {['folder','batchFolder'].includes(dialog.type)?<label>{dialog.type==='folder'?text.parent:text.folders}<select aria-label={dialog.type==='folder'?text.parent:text.folders} value={secondary} onChange={event=>setSecondary(event.target.value)}><option value="">{text.none}</option>{(library.folders||[]).map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>:null}</>}
  </FileShareDialog>:null}
 </main>;
}
