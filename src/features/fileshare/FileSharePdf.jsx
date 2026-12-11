import {useEffect,useRef,useState} from 'react';
import {getDocument,GlobalWorkerOptions,TextLayer} from 'pdfjs-dist';
import {fileShareContentUrl} from '../../../shared/fileshare_contract.js';
// The page, text-layer and pager rules travel with this component: a caller that
// lazily imports only the PDF viewer (the chat attachment panel) still gets them.
import './fileshare-pdf.css';

const assets=(import.meta.env?.BASE_URL||'/')+'fileshare-pdf-assets/';
GlobalWorkerOptions.workerSrc=assets+'pdf.worker.min.mjs';
// Canvas memory stays bounded without refusing a page: an oversized page is
// rasterised at a lower pixel ratio instead of failing with a hard limit.
const PDF_RASTER_BUDGET=8_000_000;
export default function FileSharePdf({file,text,initialLocator,sourceUrl,onError,data}) {
  const host=useRef(null),canvas=useRef(null),textLayer=useRef(null);
  const [pdf,setPdf]=useState(null),[page,setPage]=useState(1),[width,setWidth]=useState(800);
  const [error,setError]=useState(''),[rendered,setRendered]=useState(0);
  // Copy stays out of the load dependency list: a text/label update must not
  // reload the document, and error copy is read through this ref.
  const textRef=useRef(text);textRef.current=text;
  useEffect(()=>{
    let live=true;setError('');setPdf(null);setPage(Math.max(1,Number(initialLocator?.page)||1));setRendered(0);
    const shared={
      cMapUrl:assets+'cmaps/',cMapPacked:true,
      standardFontDataUrl:assets+'standard_fonts/',wasmUrl:assets+'wasm/',iccUrl:assets+'iccs/',
      isEvalSupported:false,enableXfa:false,stopAtErrors:true,
    };
    // Bytes handed over by an attachment viewer are already bounded; the URL form
    // keeps pdf.js's own ranged requests for the file-share page.
    // pdf.js transfers the buffer it is given to its worker, so hand it a copy:
    // the caller's bytes stay usable for a later load (revision, remount).
    const copy=data?(data instanceof Uint8Array?data.slice():new Uint8Array(data.slice(0))):undefined;
    const task=getDocument(data
      ?{...shared,data:copy}
      :{...shared,url:sourceUrl||fileShareContentUrl(file.file_id),disableStream:true,disableAutoFetch:true,rangeChunkSize:64*1024});
    void task.promise.then(doc=>{if(live){setPdf(doc);setPage(value=>Math.min(doc.numPages,value));}}).catch(err=>{
      if(live){const copyText=textRef.current;const message=err.name==='PasswordException'?copyText.previewEncrypted:err.status===403?copyText.previewDenied:copyText.previewInvalid;setError(message);if(typeof onError==='function')onError(message);}
    });
    return ()=>{live=false;void task.destroy();};
  },[file.file_id,file.revision,initialLocator?.page,sourceUrl,data]);
  useEffect(()=>{
    const resize=()=>{if(host.current)setWidth(Math.max(240,Math.min(1100,host.current.clientWidth)));};
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(resize):null;
    if(host.current)observer?.observe(host.current);resize();
    return ()=>observer?.disconnect();
  },[]);
  useEffect(()=>{
    if(!pdf)return;
    let live=true,renderTask,layer;
    setRendered(0);setError('');
    void (async()=>{
      const source=await pdf.getPage(page);if(!live)return;
      const initial=source.getViewport({scale:1}),scale=width/initial.width;
      const viewport=source.getViewport({scale});
      const ratio=Math.min(2,window.devicePixelRatio||1,
        Math.sqrt(PDF_RASTER_BUDGET/(viewport.width*viewport.height)));
      const node=canvas.current;
      node.width=Math.ceil(viewport.width*ratio);node.height=Math.ceil(viewport.height*ratio);
      node.style.width=viewport.width+'px';node.style.height=viewport.height+'px';
      const context=node.getContext('2d');
      renderTask=source.render({canvasContext:context,viewport,transform:ratio===1?null:[ratio,0,0,ratio,0,0]});
      await renderTask.promise;if(!live)return;
      const container=textLayer.current;container.replaceChildren();
      container.style.setProperty('--total-scale-factor',String(scale));
      container.style.width=viewport.width+'px';container.style.height=viewport.height+'px';
      layer=new TextLayer({textContentSource:await source.getTextContent(),container,viewport});
      await layer.render();if(live)setRendered(page);
    })().catch(err=>{if(live&&err.name!=='RenderingCancelledException'){setError(textRef.current.previewInvalid);if(typeof onError==='function')onError(textRef.current.previewInvalid);}});
    return ()=>{live=false;renderTask?.cancel();layer?.cancel();};
  },[pdf,page,width]);
  if(!pdf&&error)return <p role="status">{error}</p>;
  return <section className="fileshare-pdf" data-fileshare-preview ref={host}>
    {pdf?<nav className="fileshare-preview-pages" aria-label={text.previewPage}>
      <button type="button" data-ui-variant="secondary" aria-label={text.previewPrevious} disabled={page===1} onClick={()=>setPage(p=>p-1)}>‹</button>
      <span>{text.previewPage} {page} / {pdf.numPages}</span>
      <button type="button" data-ui-variant="secondary" aria-label={text.previewNext} disabled={page===pdf.numPages} onClick={()=>setPage(p=>p+1)}>›</button>
    </nav>:null}
    {error?<p role="status">{error}</p>:null}
    {!rendered&&!error?<p role="status">{text.loading}</p>:null}
    <div className="fileshare-pdf-page" data-pdf-rendered={rendered||undefined}>
      <canvas ref={canvas} aria-label={file.name}/>
      <div ref={textLayer} className="fileshare-pdf-text-layer"/>
    </div>
  </section>;
}
