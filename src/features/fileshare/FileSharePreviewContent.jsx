import {lazy,Suspense,useEffect,useMemo,useState} from 'react';
import {isolatedFileShareHtml,fileSharePreviewMessage} from './fileSharePreviewPolicy.js';
import './fileshare-preview.css';
import {libraryCellAddress,libraryLocatorLabel} from './fileLibraryPolicy.js';
import {fileShareDeviceContentBlob,fileShareDeviceContentUrl} from '../../../shared/fileshare_device_content.js';

async function deviceTextPreview(file,signal) {
  signal.throwIfAborted();const blob=fileShareDeviceContentBlob(file.file_id);
  if(!blob)throw new Error('fileshare_unavailable');
  const content=new TextDecoder().decode(await blob.slice(0,1024*1024).arrayBuffer());signal.throwIfAborted();
  return {preview:{kind:'text',text:content,truncated:blob.size>1024*1024}};
}

const PdfPreview=lazy(()=>import('./FileSharePdf.jsx'));
function PageControls({index,total,text,onChange}) {
  return <nav className="fileshare-preview-pages" aria-label={text.previewPage}>
    <button type="button" data-ui-variant="secondary" aria-label={text.previewPrevious} disabled={index===0} onClick={()=>onChange(index-1)}>‹</button>
    <span>{text.previewPage} {index+1} / {total}</span>
    <button type="button" data-ui-variant="secondary" aria-label={text.previewNext} disabled={index+1>=total} onClick={()=>onChange(index+1)}>›</button>
  </nav>;
}
export default function FileSharePreviewContent({file,text,initialLocator}) {
  const [state,setState]=useState({loading:true}),[index,setIndex]=useState(Math.max(0,(Number(initialLocator?.page)||1)-1));
  const [start,setStart]=useState('');
  // The search locator only positions the initial preview: paging or choosing
  // another worksheet must not keep constraining the window.
  const [locator,setLocator]=useState(initialLocator?.cell||'');
  useEffect(()=>{setIndex(Math.max(0,(Number(initialLocator?.page)||1)-1));setStart('');setLocator(initialLocator?.cell||'');},[file.file_id,file.revision,initialLocator?.page,initialLocator?.cell]);
  useEffect(()=>{
    if(file.device_copy&&file.preview_kind!=='text'){
      // A device copy keeps its own bytes locally, so formats the browser can
      // render still get their real viewer; only formats without a client-side
      // renderer fall back to the local index text.
      const deviceUrl=fileShareDeviceContentUrl(file.file_id);
      if(file.preview_kind==='pdf'&&deviceUrl){setState({preview:{kind:'pdf'}});return;}
      // Only ordinary native images are browser-renderable. Converted formats
      // (HEIC/HEIF/TIFF...) keep the existing index-text fallback.
      if(file.preview_kind==='image'&&deviceUrl){setState({preview:{kind:'image',src:deviceUrl,pages:1}});return;}
      const rows=file.device_segments||[];setState({preview:{kind:'text',simplified:true,text:rows.map(row=>libraryLocatorLabel(row.locator)+'\n'+row.text).join('\n\n')||text.previewFailed}});return;
    }
    if(file.preview_kind==='pdf'){setState({preview:{kind:'pdf'}});return;}
    const controller=new AbortController();let live=true;
    setState(previous=>({...previous,loading:true,error:''}));
    const pending=file.device_copy?deviceTextPreview(file,controller.signal):fetch('/api/fileshare/files/'+file.file_id+'/preview?page='+index+(locator?'&cell='+encodeURIComponent(locator):'')+(start?'&start='+encodeURIComponent(start):''),{
      signal:controller.signal,cache:'no-cache',
    }).then(async response=>{
      const data=await response.json().catch(()=>({}));
      if(!response.ok||data.ok!==true){const error=new Error(data.error_code||'fileshare_preview_invalid');error.status=response.status;throw error;}
      return data;
    });
    void pending.then(data=>{if(live)setState({preview:data.preview});}).catch(error=>{if(live&&error.name!=='AbortError')setState({error:fileSharePreviewMessage(error.message,error.status,text)});});
    return ()=>{live=false;controller.abort();};
  },[file.file_id,file.revision,file.preview_kind,file.device_copy,index,start,locator,text]);
  const preview=state.preview;
  const srcDoc=useMemo(()=>preview?.kind==='html'?isolatedFileShareHtml(preview.html,window):'',[preview]);
  useEffect(()=>{if(state.preview?.kind==='workbook'&&initialLocator?.cell)document.querySelector('[data-fileshare-cell="'+initialLocator.cell+'"]')?.scrollIntoView?.({block:'center',inline:'center'});},[state.preview,initialLocator?.cell]);
  if(state.error)return <p role="status" className="fileshare-preview-error">{state.error}</p>;
  if(!preview)return <p role="status">{text.loading}</p>;
  if(preview.kind==='pdf')return <Suspense fallback={<p role="status">{text.loading}</p>}><PdfPreview file={file} text={text} initialLocator={initialLocator} sourceUrl={file.device_copy?fileShareDeviceContentUrl(file.file_id):undefined}/></Suspense>;
  return <section className="fileshare-preview-content" data-fileshare-preview>
    {state.loading?<p role="status">{text.loading}</p>:null}
    {preview.simplified?<p className="fileshare-preview-note">{text.previewSimplified}</p>:null}
    {preview.truncated?<p role="status">{text.previewTruncated}</p>:null}
    {preview.kind==='html'?<>
      {!preview.simplified?<p className="fileshare-preview-note">{text.previewIsolated}</p>:null}
      <iframe title={file.name} sandbox="" referrerPolicy="no-referrer" srcDoc={srcDoc} />
    </>:null}
    {preview.kind==='text'?<pre className="fileshare-preview-text">{preview.text}</pre>:null}
    {preview.kind==='image'?<>
      {preview.pages>1?<PageControls index={index} total={preview.pages} text={text} onChange={setIndex}/>:null}
      <img className="fileshare-converted-image" alt={file.name} title={file.name} src={preview.src} onError={()=>setState({error:text.previewInvalid})}/>
    </>:null}
    {preview.kind==='workbook'?<>
      <label className="fileshare-preview-sheet">{text.previewSheet}
        <select aria-label={text.previewSheet} value={index} disabled={state.loading} onChange={event=>{setStart('');setLocator('');setIndex(Number(event.target.value));}}>
          {preview.names.map((name,i)=><option key={i} value={i}>{name}</option>)}
        </select>
      </label>
      {(preview.prev_rows_cell||preview.next_rows_cell||preview.prev_columns_cell||preview.next_columns_cell)?<nav className="fileshare-preview-pages" aria-label={text.previewPage}>
        <button type="button" data-ui-variant="secondary" aria-label={text.previewRows+' '+text.previewPrevious} disabled={!preview.prev_rows_cell||state.loading} onClick={()=>{setLocator('');setStart(preview.prev_rows_cell);}}>‹ {text.previewRows}</button>
        <button type="button" data-ui-variant="secondary" aria-label={text.previewRows+' '+text.previewNext} disabled={!preview.next_rows_cell||state.loading} onClick={()=>{setLocator('');setStart(preview.next_rows_cell);}}>{text.previewRows} ›</button>
        <button type="button" data-ui-variant="secondary" aria-label={text.previewColumns+' '+text.previewPrevious} disabled={!preview.prev_columns_cell||state.loading} onClick={()=>{setLocator('');setStart(preview.prev_columns_cell);}}>‹ {text.previewColumns}</button>
        <button type="button" data-ui-variant="secondary" aria-label={text.previewColumns+' '+text.previewNext} disabled={!preview.next_columns_cell||state.loading} onClick={()=>{setLocator('');setStart(preview.next_columns_cell);}}>{text.previewColumns} ›</button>
      </nav>:null}
      <div className="fileshare-preview-table"><table><tbody>
        {preview.rows.map((row,r)=><tr key={r}>{row.map((value,c)=><td key={c} data-fileshare-cell={libraryCellAddress((preview.start_row||0)+r,(preview.start_column||0)+c)} className={libraryCellAddress((preview.start_row||0)+r,(preview.start_column||0)+c)===initialLocator?.cell?'is-target':undefined}>{value}</td>)}</tr>)}
      </tbody></table></div>
    </>:null}
    {preview.kind==='slides'?<>
      <PageControls index={index} total={preview.pages} text={text} onChange={setIndex}/>
      <article className="fileshare-preview-slide">
        <pre>{preview.slides[0]?.text}</pre>
        {preview.slides[0]?.images.map((src,i)=><img key={i} alt="" src={src}/>)}
      </article>
    </>:null}
    {preview.kind==='archive'?<>
      <h2>{text.previewArchive} ({preview.total})</h2>
      {!preview.entries.length?<p>{text.previewArchiveEmpty}</p>:
      <div className="fileshare-preview-table"><table>
        <thead><tr><th>{text.name}</th><th>{text.size}</th></tr></thead>
        <tbody>{preview.entries.map((entry,i)=><tr key={i}><td>{entry.name}</td><td>{entry.directory?'—':entry.size.toLocaleString()+' B'}</td></tr>)}</tbody>
      </table></div>}
    </>:null}
  </section>;
}
