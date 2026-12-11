import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {fileShareContentUrl} from '../../../shared/fileshare_contract.js';
import {shareRequest} from './fileShareClient.js';
import {libraryLocatorLabel} from './fileLibraryPolicy.js';
import {FileLibraryPlayer} from './FileLibraryMedia.jsx';
const DocumentPreview=lazy(()=>import('./FileSharePreviewContent.jsx'));
export function FileLibrarySegments({file,text,baseText,onSeek,offline=false,initialLocator}) {
 const [offset,setOffset]=useState(null),[state,setState]=useState({loading:true}),target=useRef(null),locatorKey=JSON.stringify(initialLocator||null);
 useEffect(()=>{
  const controller=new AbortController();let live=true;const start=offset||0;
  if(offline){const rows=file.device_segments||[];let actual=start;if(offset===null&&initialLocator){const at=rows.findIndex(row=>JSON.stringify(row.locator)===locatorKey);if(at>=0)actual=Math.floor(at/100)*100;}setState({segments:rows.slice(actual,actual+100),offset:actual});return;}
  setState({loading:true});
  const suffix=offset===null&&initialLocator?'&locator='+encodeURIComponent(locatorKey):'';
  void shareRequest('/files/'+file.file_id+'/text?offset='+start+suffix,{signal:controller.signal}).then(data=>{if(live)setState({segments:data.segments||[],offset:data.offset||0});})
   .catch(()=>{if(live)setState({error:true});});
  return()=>{live=false;controller.abort();};
 },[file.file_id,file.revision,offset,offline,locatorKey]);
 useEffect(()=>{target.current?.scrollIntoView?.({block:'center'});},[state]);
 return <section className="file-library-transcript" aria-label={text.content}>
  {state.loading?<p role="status">{baseText.loading}</p>:state.error?<p role="status">{text.unavailable}</p>:!state.segments.length?<p>{text[file.content_status]||text.pending}</p>:
   state.segments.map((segment,index)=><button type="button" key={index} ref={JSON.stringify(segment.locator)===locatorKey?target:null} className={'file-library-hit'+(JSON.stringify(segment.locator)===locatorKey?' is-target':'')} disabled={!file.available} onClick={()=>onSeek?.(segment.locator)}>
    <span>{text.location} {libraryLocatorLabel(segment.locator)}</span><span>{segment.text}</span></button>)}
  <nav><button type="button" disabled={!state.offset} onClick={()=>setOffset(Math.max(0,state.offset-100))}>{text.previous}</button><span>{Math.floor((state.offset||0)/100)+1}</span><button type="button" disabled={state.segments?.length!==100} onClick={()=>setOffset((state.offset||0)+100)}>{text.next}</button></nav>
 </section>;
}
export function FileLibraryPreviewPane({viewer,text,baseText,language,onClose,onExpand,onDetails,onPosition,onSeek,offline=false}) {
 const {file,locator}=viewer,[zoom,setZoom]=useState(1),[rotation,setRotation]=useState(0),[content,setContent]=useState(false);
 useEffect(()=>{setZoom(1);setRotation(0);setContent(locator?.kind==='text');},[file.file_id,locator?.offset]);
 return <aside className="file-library-preview-pane" aria-label={baseText.preview+': '+file.name}>
  <header><strong>{file.name}</strong><button type="button" aria-label={baseText.close} onClick={onClose}>×</button></header>
  <nav><a href={fileShareContentUrl(file.file_id,true)} download={file.name}>{baseText.download}</a><button type="button" onClick={onExpand}>{text.fullscreen}</button><button type="button" onClick={onDetails}>{text.details}</button></nav>
  {file.preview_kind==='image'?<><div className="file-library-image-tools"><label>{text.zoom}<input type="range" min="1" max="4" step="0.1" value={zoom} onChange={event=>setZoom(Number(event.target.value))}/></label><button type="button" onClick={()=>setRotation(value=>(value+90)%360)}>{text.rotate}</button></div>
   <div className="file-library-image-preview"><img alt={file.name} src={fileShareContentUrl(file.file_id)} style={{transform:'scale('+zoom+') rotate('+rotation+'deg)'}}/></div></>:
   file.preview_kind==='video'?<FileLibraryPlayer video request={{file,start:locator?.start??file.playback_position??0,play:false}} text={text} onPosition={onPosition}/>:
   <Suspense fallback={<p role="status">{baseText.loading}</p>}><DocumentPreview file={file} text={baseText} initialLocator={locator}/></Suspense>}
  <button type="button" aria-expanded={content} onClick={()=>setContent(value=>!value)}>{text.content}</button>
  {content?<FileLibrarySegments file={file} text={text} baseText={baseText} onSeek={onSeek} offline={offline} initialLocator={locator}/>:null}
 </aside>;
}
