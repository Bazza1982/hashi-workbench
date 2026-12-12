import {useState} from 'react';
import {FileShareDialog} from './FileShareViews.jsx';
import {fileLibraryFailureText} from './fileLibraryText.js';
import {FileLibrarySegments} from './FileLibraryPreview.jsx';
import {libraryDateRange} from './fileLibraryPolicy.js';
import {formatFileBytes} from '../../../shared/fileshare_contract.js';
export const LIBRARY_KINDS=['image','image-converted','video','audio','pdf','document','workbook','slides','text','web','archive','unsupported'];
const selected=event=>[...event.target.selectedOptions].map(option=>option.value);
export function LibraryFilters({filters,library,text,baseText,onClose,onApply}) {
 const [draft,setDraft]=useState({...filters}),set=(key,value)=>setDraft(current=>{const next={...current};if(value===''||value===undefined||Array.isArray(value)&&!value.length)delete next[key];else next[key]=value;return next;});
 const choices=(key,label,values)=><label>{label}<select multiple size={Math.min(4,Math.max(2,values.length))} value={Array.isArray(draft[key])?draft[key]:draft[key]?[draft[key]]:[]} onChange={event=>set(key,selected(event))}>
  {values.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>;
 return <FileShareDialog title={text.filters} text={baseText} onClose={onClose} onSubmit={()=>onApply(draft)} submitLabel={text.apply}>
  <div className="file-library-form-grid">
   {choices('kind',text.type,LIBRARY_KINDS.map(id=>({id,name:text.kinds[id]})))}
   {choices('agent_identity',text.agent,(library.agents||[]).map(row=>({...row,name:row.name+' · '+row.id.slice(-8)})))}
   {choices('direction',text.direction,['sent','received','manual'].map(id=>({id,name:text[id]})))}
   {choices('connection_id',text.source,(library.connections||[]).map(row=>({id:row.id,name:row.name})))}
   <label>{text.date}<select defaultValue="" onChange={event=>setDraft(current=>({...current,...libraryDateRange(event.target.value)}))}>
    <option value="">{text.none}</option>{['today','yesterday','last7','lastWeek','thisMonth'].map(key=><option key={key} value={key}>{text[key]}</option>)}
   </select></label>
   {['from','to'].map(key=><label key={key}>{text[key]}<input type="date" value={draft[key]?new Date(draft[key]).toLocaleDateString('en-CA'):''}
    onChange={event=>set(key,event.target.value?new Date(event.target.value+'T00:00:00').toISOString():undefined)}/></label>)}
   {choices('retention',text.include,['retained','reference','waiting','missing'].map(id=>({id,name:text[id]})))}
   {choices('content_status',text.content,['ready','partial','pending','failed','unavailable'].map(id=>({id,name:text[id]})))}
   <label>{text.tag}<input value={Array.isArray(draft.tag)?draft.tag.join(', '):draft.tag||''} onChange={event=>set('tag',event.target.value.split(',').map(value=>value.trim()).filter(Boolean))}/></label>
   {[['min_size','sizeFrom',1],['max_size','sizeTo',1],['min_duration','durationFrom',1000],['max_duration','durationTo',1000]].map(([key,label,unit])=><label key={key}>{text[label]}<input type="number" min="0" step="1"
    value={draft[key]===undefined?'':draft[key]/unit} onChange={event=>set(key,event.target.value===''?undefined:Number(event.target.value)*unit)}/></label>)}
  </div><button type="button" onClick={()=>setDraft({q:filters.q||''})}>{text.reset}</button>
 </FileShareDialog>;
}
function Switch({checked,label,onChange}) {
 return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="fileshare-switch" onClick={()=>onChange(!checked)}/>;
}
function SettingRow({title,hint,checked,onChange}) {
 return <div className="fileshare-switch-row"><span className="fileshare-switch-row-copy"><strong>{title}</strong>{hint?<small>{hint}</small>:null}</span><Switch checked={checked} label={title} onChange={onChange}/></div>;
}
export function LibrarySettings({library,text,baseText,onClose,onSave,busy}) {
 const [draft,setDraft]=useState(()=>({...library.settings})),set=(key,value)=>setDraft(current=>({...current,[key]:value}));
 // The draft and the comparison belong to the settings this dialog opened with. The list
 // behind `library` keeps being polled, so comparing an old draft with a newer snapshot
 // would read another tab's saved scope as a local edit and write the stale one back over
 // it. Only what a person actually changed here travels; every other key keeps the value
 // the server holds now, while `expected_revision` stays the newest one seen, so a write
 // that lands after the last refresh is still reported as a conflict.
 const [opened]=useState(()=>library.settings),same=(left,right)=>JSON.stringify(left??null)===JSON.stringify(right??null);
 const machines=(library.connections||[]).filter(row=>row.enabled);
 const indexing=draft.content_paused!==true;
 return <FileShareDialog title={text.collectSettings} text={baseText} onClose={onClose} busy={busy} wide onSubmit={()=>{
  const change={};
  for(const key of ["content_paused","media_processing","allow_compute","processing_connection_id","trash_days"])if(key in draft&&!same(draft[key],opened[key]))change[key]=draft[key];
  onSave(change,library.settings.revision);
 }}>
  <section className="fileshare-settings-section"><h3>{text.sectionContent}</h3>
   <SettingRow title={text.contentToggle} hint={text.contentToggleHint} checked={indexing} onChange={value=>set("content_paused",!value)}/>
   <SettingRow title={text.mediaToggle} checked={draft.media_processing===true} onChange={value=>set("media_processing",value)}/>
   <SettingRow title={text.computeToggle} checked={draft.allow_compute===true} onChange={value=>set("allow_compute",value)}/>
   <label>{text.processingTarget}<select value={draft.processing_connection_id||""} onChange={event=>set("processing_connection_id",event.target.value||null)}>
    <option value="">{text.none}</option>{machines.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
   <p className="fileshare-settings-hint">{text.processingHint}</p>
  </section>
  <section className="fileshare-settings-section"><h3>{text.sectionRetention}</h3>
   <label>{text.retentionDays}<input type="number" min="1" max="365" value={draft.trash_days||30} onChange={event=>set("trash_days",Number(event.target.value))}/></label>
   {library.storage?<p className="fileshare-settings-hint">{text.storage}: {formatFileBytes(library.storage.managed_bytes)}{library.limits?.storage_bytes?` / ${formatFileBytes(library.limits.storage_bytes)}`:''} · {text.derived}: {formatFileBytes(library.storage.derived_bytes)}</p>:null}
  </section>
 </FileShareDialog>;
}
export function LibraryDetails({file,folders,text,baseText,language,onClose,onSave,onSource,onMatch,busy,readOnly,offline}) {
 const [draft,setDraft]=useState(()=>({notes:file.notes||'',tags:file.tags||[],folders:file.folders||[],version_group:file.version_group||''}));
 return <FileShareDialog title={text.details+': '+file.name} text={baseText} onClose={onClose} busy={busy} onSubmit={readOnly?undefined:()=>onSave({...draft,version_group:draft.version_group||null,expected_revision:file.revision})}>
  <dl className="file-library-details"><dt>{text.original}</dt><dd>{file.original_name||file.name}</dd><dt>{text.content}</dt><dd>{text[file.content_status]||text.unavailable}</dd>
   <dt>{text.source}</dt><dd>{text[file.retention]||text.manual}</dd></dl>
  {file.retention_error||file.content_error?<p role="status">{fileLibraryFailureText(file.retention_error||file.content_error,text,baseText)}</p>:null}
  <label>{text.tag}<input disabled={readOnly} value={draft.tags.join(', ')} onChange={event=>setDraft(current=>({...current,tags:event.target.value.split(',').map(value=>value.trim()).filter(Boolean)}))}/></label>
  <label>{text.folders}<select multiple value={draft.folders} disabled={readOnly} onChange={event=>setDraft(current=>({...current,folders:selected(event)}))}>{folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>
  <label>{text.notes}<textarea disabled={readOnly} maxLength={8000} rows="4" value={draft.notes} onChange={event=>setDraft(current=>({...current,notes:event.target.value}))}/></label>
  <label>{text.version}<input disabled={readOnly} value={draft.version_group} onChange={event=>setDraft(current=>({...current,version_group:event.target.value}))}/></label>
  <details><summary>{text.content}</summary><FileLibrarySegments file={file} text={text} baseText={baseText} onSeek={onMatch} offline={offline}/></details>
  <h3>{text.provenance}</h3>{(file.origins||[]).map(origin=><div className="file-library-origin" key={origin.source_key}>
   <strong>{origin.agent_name||text.manual}</strong><time title={origin.original_timestamp||origin.timestamp}>{new Date(origin.timestamp).toLocaleString(language,{timeZoneName:'short'})}</time><span>{origin.filename}</span>
   {origin.message_id?<button type="button" onClick={()=>onSource(origin)}>{text.openSource}</button>:null}
  </div>)}<p>{text.externalCopies}</p>
 </FileShareDialog>;
}
