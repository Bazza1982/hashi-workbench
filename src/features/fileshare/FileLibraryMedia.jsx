import {useEffect,useRef,useState} from 'react';
import {fileShareContentUrl} from '../../../shared/fileshare_contract.js';
import {FileShareDialog} from './FileShareViews.jsx';
import {HistoryBody} from '../chat-search/SearchHistory.jsx';
import {searchText} from '../chat-search/searchText.js';
import {shareRequest} from './fileShareClient.js';
import {fetchSave} from './fileLibraryDownload.js';
export function FileLibraryPlayer({request,text,baseText={},onPosition,onClose,onEnded,video=false}) {
 const node=useRef(null),lastSaved=useRef(0),[error,setError]=useState(''),[playing,setPlaying]=useState(false),[elapsed,setElapsed]=useState(0),[duration,setDuration]=useState(0);
 const time=value=>{const seconds=Math.max(0,Math.floor(Number(value)||0));return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');};
 const [saveError,setSaveError]=useState('');
 // The notice offers a download, and it has to fail the same way the rows do: fetch first, report in place.
 const downloadNow=()=>{setSaveError('');void fetchSave(fileShareContentUrl(file.file_id,true),file.name).catch(reason=>setSaveError(reason?.message||text.playError||'download_failed'));};
 const {file,start=0,play=false}=request;
 useEffect(()=>{setError('');lastSaved.current=0;if(node.current?.readyState>=1)ready();else if(play)void node.current?.play().catch(()=>setError(text.playError));},[file.file_id,start,play]);
 const save=force=>{const current=node.current;if(current&&(force||Date.now()-lastSaved.current>5000)){lastSaved.current=Date.now();onPosition?.(file,current.currentTime);}};
 const ready=()=>{const current=node.current;if(!current)return;setDuration(Number.isFinite(current.duration)?current.duration:0);current.currentTime=Math.min(Math.max(0,start),Number.isFinite(current.duration)?current.duration:start);if(play)void current.play().catch(()=>setError(text.playError));};
 const Media=video?'video':'audio';
 return <section className={'file-library-player'+(video?' is-video':'')} aria-label={file.name} data-player-failed={error?'true':undefined}>
  <strong>{file.name}</strong>
  <Media key={file.file_id} ref={node} controls={video} autoPlay={false} preload="metadata" src={fileShareContentUrl(file.file_id)} onLoadedMetadata={ready}
   onTimeUpdate={()=>{setElapsed(Number.isFinite(node.current?.currentTime)?node.current.currentTime:0);save(false);}} onPlay={()=>setPlaying(true)} onPause={()=>{setPlaying(false);save(true);}} onEnded={()=>{save(true);onEnded?.();}} onError={()=>setError(text.playError)}/>
  {!video&&!error?<div className="file-library-audio-controls"><button type="button" aria-label={playing?text.pause:text.play} onClick={()=>{if(node.current.paused)void node.current.play().catch(()=>setError(text.playError));else node.current.pause();}}>{playing?text.pause:text.play}</button>
   <span>{time(elapsed)}</span><input type="range" aria-label={text.location} min="0" max={duration||1} step="0.1" value={Math.min(elapsed,duration||1)} disabled={!duration}
    onChange={event=>{node.current.currentTime=Number(event.target.value);setElapsed(Number(event.target.value));save(true);}}/><span>{duration?time(duration):"—"}</span></div>:null}
  {error?null:<div className="file-library-player-tools">
   <button type="button" onClick={()=>{node.current.currentTime=Math.max(0,node.current.currentTime-15);save(true);}}>{text.back15}</button>
   <button type="button" onClick={()=>{node.current.currentTime=Math.min(node.current.duration||Infinity,node.current.currentTime+15);save(true);}}>{text.forward15}</button>
   <label>{text.speed}<select defaultValue="1" onChange={event=>{node.current.playbackRate=Number(event.target.value);}}>
    {[0.5,0.75,1,1.25,1.5,2].map(value=><option key={value}>{value}</option>)}
   </select></label>
   {onClose?<button type="button" onClick={()=>{save(true);node.current?.pause();onClose();}}>{text.stop}</button>:null}
  </div>}{error?<div className="file-library-player-notice"><p role="status">{saveError?<span role="alert" data-testid="file-library-player-download-error">{saveError}</span>:error}</p><button type="button" data-testid="file-library-player-download" onClick={downloadNow}>{baseText.download||text.playError}</button>{onClose?<button type="button" onClick={()=>{node.current?.pause();onClose();}}>{text.stop}</button>:null}</div>:null}
 </section>;
}
export function FileLibrarySource({file,origin,text,baseText,language,onClose}) {
 const [state,setState]=useState({loading:true}),target=useRef(null);
 useEffect(()=>{
  const controller=new AbortController();let live=true;
  const timer=setTimeout(()=>controller.abort(),30000);
  void shareRequest('/files/'+file.file_id+'/source/'+encodeURIComponent(origin.source_key),{signal:controller.signal})
   .then(data=>{if(live)setState({source:data.source});}).catch(()=>{if(live)setState({error:true});});
  return()=>{live=false;clearTimeout(timer);controller.abort();};
 },[file.file_id,origin.source_key]);
 useEffect(()=>{if(state.source)target.current?.scrollIntoView?.({block:'center'});},[state.source]);
 return <FileShareDialog title={text.sourceHistory} text={baseText} onClose={onClose}>
  <p>{text.readOnlyHistory}</p><p>{origin.agent_name} · <time title={origin.original_timestamp||origin.timestamp}>{new Date(origin.timestamp).toLocaleString(language,{timeZoneName:'short'})}</time></p>
  {state.loading?<p role="status">{baseText.loading}</p>:state.error?<p role="alert">{text.sourceUnavailable}</p>:
   <div className="file-library-source-history">{state.source.messages.map(message=><article key={message.message_id} ref={message.message_id===state.source.target_message_id?target:null}
    className={message.message_id===state.source.target_message_id?'is-target':''}>
    <small>{message.role==='user'?text.sent:text.received} · {new Date(message.timestamp||message.created_at||message.ts).toLocaleString(language,{timeZoneName:'short'})}</small>
    <HistoryBody message={message} query="" text={searchText(language)} language={language}/>
    {(message.attachments||[]).map(attachment=><p key={attachment.attachment_id}>{attachment.attachment_id===origin.attachment_id?<mark>{attachment.filename}</mark>:attachment.filename}</p>)}
   </article>)}</div>}
 </FileShareDialog>;
}
