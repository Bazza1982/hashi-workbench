// One bounded, disposable parser Worker; no host paths, network fetches or writes.
import {parentPort,workerData} from 'node:worker_threads';
import path from 'node:path';
import {createRequire} from 'node:module';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';
import parseRTF from 'rtf-parser';
import SevenZip from '7z-wasm';
import {inspectCentralDirectory,parseXml,xmlText,parseRelationships} from './office_package_inspector.js';
import {inspectWordPackage} from './word_package_inspector.js';
import {fileSharePreviewKind} from '../shared/fileshare_contract.js';

const {filename,page,limits}=workerData,bytes=Buffer.from(workerData.bytes);
const require=createRequire(import.meta.url);
function fail(code='fileshare_preview_invalid',status=422){const e=new Error(code);e.code=code;e.status=status;throw e;}
function boundedText(text) {if(Buffer.byteLength(text)>limits.textBytes)fail('fileshare_preview_limit',413);return text;}
function attr(node,name) {const attrs=Object.values(node.attributes||{});return (attrs.find(a=>a.name==='r:'+name)||attrs.find(a=>a.local===name))?.value;}
async function officeZip() {
  inspectCentralDirectory(bytes);
  const zip=await JSZip.loadAsync(bytes,{createFolders:false});
  // Validate *all* XML before handing any part to another parser.
  for(const name of Object.keys(zip.files))if(/\.(xml|rels)$/i.test(name))await xmlText(zip,name);
  return zip;
}
function compound() {
  const cfb=XLSX.CFB.read(bytes,{type:'buffer'});
  if(cfb.FullPaths.some(name=>/\/(?:EncryptedPackage|EncryptionInfo)$/i.test(name)))fail('fileshare_preview_encrypted');
  return cfb;
}
function detectKind() {
  let kind=fileSharePreviewKind({name:filename});
  const signature=bytes.subarray(0,1024).toString('latin1');
  if(kind!=='unsupported')return kind;
  if(signature.includes('%PDF-'))return 'pdf';
  if(bytes.subarray(4,8).toString()==='ftyp')return 'image-converted';
  if(signature.startsWith('\x89PNG')||signature.startsWith('\xff\xd8')||signature.startsWith('II*\x00')||signature.startsWith('MM\x00*'))return 'image-converted';
  if(signature.startsWith('PK\x03\x04')||signature.startsWith('PK\x05\x06'))return 'archive';
  if(signature.startsWith('\xd0\xcf\x11\xe0')) {
    const files=compound().FullPaths.join('\n');
    if(/WordDocument/.test(files))return 'document';
    if(/PowerPoint Document/.test(files))return 'slides';
    if(/(?:Workbook|Book)/.test(files))return 'workbook';
  }
  if(/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(signature)||/^\s*(?:<!doctype html[^>]*>\s*)?<html\b/i.test(signature))return 'web';
  fail('fileshare_preview_unsupported',415);
}
async function word() {
  if(bytes.subarray(0,2).toString()==='PK') {
    await inspectWordPackage(bytes,{filename:'preview.docx'});
    const result=await mammoth.convertToHtml({buffer:bytes},{externalFileAccess:false,
      convertImage:mammoth.images.imgElement(async image=>{
        const data=await image.read('base64');
        if(data.length>1024*1024)return {src:'',alt:''};
        return {src:'data:'+image.contentType+';base64,'+data};
      }),
    });
    return {kind:'html',html:boundedText(result.value),simplified:true};
  }
  if(path.extname(filename).toLowerCase()==='.rtf') {
    if(bytes.length>limits.textBytes)fail('fileshare_preview_limit',413);
    if(!bytes.toString('ascii',0,6).startsWith('{\\rtf'))fail();
    const doc=await new Promise((resolve,reject)=>parseRTF.string(bytes.toString('latin1'),(error,value)=>error?reject(error):resolve(value)));
    const flatten=node=>typeof node?.value==='string'?node.value:(node?.content||[]).map(flatten).join(node===doc?'\n':'');
    return {kind:'text',text:boundedText(flatten(doc)),simplified:true};
  }
  compound();
  const doc=await new WordExtractor().extract(bytes);
  return {kind:'text',text:boundedText([doc.getBody(),doc.getFootnotes?.(),doc.getHeaders?.(),doc.getFooters?.()].filter(Boolean).join('\n\n')),simplified:true};
}
async function workbook() {
  if(bytes.subarray(0,2).toString()==='PK')await officeZip();else compound();
  const focus=workerData.focus?.cell;
  const startCell=workerData.focus?.start;
  for(const value of [focus,startCell])if(value&&!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(value))fail('fileshare_preview_page',400);
  const target=focus?XLSX.utils.decode_cell(focus):null;
  const anchor=startCell?XLSX.utils.decode_cell(startCell):null;
  const readRows=target?Math.min(10001,target.r+limits.rows+1):Math.max(limits.rows+1,(anchor?.r||0)+limits.rows+1);
  const book=XLSX.read(bytes,{type:'buffer',cellFormula:false,cellHTML:false,cellStyles:false,sheetRows:readRows});
  if(!book.SheetNames.length)fail();
  const names=book.SheetNames;
  if(page>=names.length)fail('fileshare_preview_page',400);
  const sheet=book.Sheets[names[page]],range=XLSX.utils.decode_range(sheet['!ref']||'A1');
  // An explicit start anchor owns the window during row/column paging; the
  // original search locator only decides the initial position.
  if(anchor){range.s.r=Math.max(range.s.r,anchor.r);range.s.c=Math.max(range.s.c,anchor.c);}
  else if(target){range.s.r=Math.max(range.s.r,target.r-20);range.s.c=Math.max(range.s.c,target.c-8);}
  const rows=[];
  const endRow=Math.min(range.e.r,range.s.r+limits.rows-1),endColumn=Math.min(range.e.c,range.s.c+limits.columns-1);
  for(let r=range.s.r;r<=endRow;r++){
    const cells=[];for(let c=range.s.c;c<=endColumn;c++){
      const cell=sheet[XLSX.utils.encode_cell({r,c})];
      cells.push(cell?String(cell.w ?? XLSX.utils.format_cell(cell)):'');
    }rows.push(cells);
  }
  // The bounded window must stay navigable: expose the anchor cells of the
  // neighbouring row and column pages instead of stopping silently at 500x64.
  const pageStartRow=range.s.r,pageStartColumn=range.s.c;
  const prevRows=pageStartRow>0?XLSX.utils.encode_cell({r:Math.max(0,pageStartRow-limits.rows),c:pageStartColumn}):'';
  const nextRows=endRow<range.e.r?XLSX.utils.encode_cell({r:endRow+1,c:pageStartColumn}):'';
  const prevColumns=pageStartColumn>0?XLSX.utils.encode_cell({r:pageStartRow,c:Math.max(0,pageStartColumn-limits.columns)}):'';
  const nextColumns=endColumn<range.e.c?XLSX.utils.encode_cell({r:pageStartRow,c:endColumn+1}):'';
  return {kind:'workbook',names:names.slice(0,limits.sheets),index:page,rows,
    start_row:pageStartRow,start_column:pageStartColumn,
    prev_rows_cell:prevRows,next_rows_cell:nextRows,
    prev_columns_cell:prevColumns,next_columns_cell:nextColumns,
    truncated:range.e.r>endRow||range.e.c>endColumn||Boolean(sheet['!fullref'])||names.length>limits.sheets,simplified:true};
}
function xmlParagraphs(xml) {
  let inText=0,text='';
  parseXml(xml,{open(node){if(node.local==='t')inText++;if(node.local==='br')text+='\n';},
    text(value){if(inText)text+=value;},close(node){if(node.local==='t')inText--;if(node.local==='p')text+='\n';}});
  return boundedText(text);
}
async function slides() {
  if(bytes.subarray(0,2).toString()!=='PK')return legacySlides();
  const zip=await officeZip();
  const presentation=await xmlText(zip,'ppt/presentation.xml',{required:true});
  const relationships=parseRelationships(await xmlText(zip,'ppt/_rels/presentation.xml.rels',{required:true}));
  const ids=[];parseXml(presentation,{open(node){if(node.local==='sldId')ids.push(attr(node,'id'));}});
  if(!ids.length||ids.length>limits.pages)fail('fileshare_preview_limit',413);
  if(page>=ids.length)fail('fileshare_preview_page',400);
  const result=[];
  for(const id of [ids[page]]){
    const relation=relationships.find(r=>r.id===id&&!r.external&&/\/slide$/.test(r.type));
    if(!relation)fail();
    const target=path.posix.normalize(path.posix.join('ppt',relation.target));
    if(!target.startsWith('ppt/slides/'))fail();
    const text=xmlParagraphs(await xmlText(zip,target,{required:true}));
    const relName=path.posix.join(path.posix.dirname(target),'_rels',path.posix.basename(target)+'.rels');
    const relXml=await xmlText(zip,relName),images=[];
    if(relXml)for(const item of parseRelationships(relXml)){
      if(item.external||!/\/image$/.test(item.type))continue;
      const name=path.posix.normalize(path.posix.join(path.posix.dirname(target),item.target));
      const extension=path.posix.extname(name).slice(1).toLowerCase();
      if(!name.startsWith('ppt/media/')||!['png','jpg','jpeg','gif','webp'].includes(extension))continue;
      const entry=zip.file(name);if(!entry)continue;
      const data=await entry.async('nodebuffer');if(data.length>512*1024)continue;
      images.push('data:image/'+(extension==='jpg'?'jpeg':extension)+';base64,'+data.toString('base64'));
    }
    result.push({text,images});
  }
  return {kind:'slides',slides:result,pages:ids.length,index:page,simplified:true};
}
function legacySlides() {
  const cfb=compound(),get=name=>cfb.FileIndex[cfb.FullPaths.findIndex(p=>p.endsWith('/'+name))]?.content;
  const data=get('PowerPoint Document'),user=get('Current User');
  if(!data||!user||user.length<20)fail();
  const offset=user.readUInt32LE(16),persist=new Map();let edit=offset,docId,seen=new Set();
  while(edit){
    if(seen.has(edit)||seen.size>1000||edit+36>data.length||data.readUInt16LE(edit+2)!==4085)fail();
    seen.add(edit);const body=edit+8;
    if(docId===undefined)docId=data.readUInt32LE(body+16);
    const directory=data.readUInt32LE(body+12);
    if(directory+8>data.length||data.readUInt16LE(directory+2)!==6002)fail();
    const end=directory+8+data.readUInt32LE(directory+4);if(end>data.length)fail();
    let at=directory+8;while(at<end){
      const header=data.readUInt32LE(at);at+=4;const count=header>>>20,id=header&0xfffff;
      if(!count||at+count*4>end)fail();
      for(let i=0;i<count;i++,at+=4)if(!persist.has(id+i))persist.set(id+i,data.readUInt32LE(at));
    }
    edit=data.readUInt32LE(body+8);
  }
  const start=persist.get(docId);if(!Number.isSafeInteger(start)||start+8>data.length||data.readUInt16LE(start+2)!==1000)fail();
  let records=0;const result=[];let current=null;
  const walk=(from,to,depth,collect=false)=>{
    if(depth>64||to>data.length)fail();
    for(let at=from;at<to;){
      if(++records>100000||at+8>to)fail('fileshare_preview_limit',413);
      const options=data.readUInt16LE(at),type=data.readUInt16LE(at+2),size=data.readUInt32LE(at+4),end=at+8+size;
      if(end>to)fail();
      if(type===4080&&(options>>>4)===0)walk(at+8,end,depth+1,true);
      else if(collect){
        if(type===1011){current={text:'',images:[]};result.push(current);}
        else if(current&&type===4000)current.text+=data.subarray(at+8,end).toString('utf16le')+'\n';
        else if(current&&type===4008)current.text+=data.subarray(at+8,end).toString('latin1')+'\n';
      }else if((options&15)===15)walk(at+8,end,depth+1,false);
      at=end;
    }
  };
  walk(start+8,start+8+data.readUInt32LE(start+4),0);
  if(!result.length)fail();if(page>=result.length)fail('fileshare_preview_page',400);
  return {kind:'slides',slides:[{...result[page],text:boundedText(result[page].text)}],pages:result.length,index:page,simplified:true};
}
async function archive() {
  const signature=bytes.subarray(0,4).toString('latin1');
  if(signature==='PK\x03\x04'||signature==='PK\x05\x06'){
    if(signature==='PK\x05\x06'&&bytes.length===22)return {kind:'archive',entries:[],total:0};
    const central=inspectCentralDirectory(bytes);
    // ZIP documents with lost extensions can still be recognized.
    if(central.entries.some(e=>e.name==='word/document.xml'))return word();
    if(central.entries.some(e=>e.name==='xl/workbook.xml'))return workbook();
    if(central.entries.some(e=>e.name==='ppt/presentation.xml'))return slides();
    return {kind:'archive',entries:central.entries.slice(0,1000).map(e=>({name:e.name,size:e.expandedBytes,directory:e.name.endsWith('/')})),
      total:central.entries.length,truncated:central.entries.length>1000};
  }
  const output=[];let outputSize=0;
  const capture=line=>{outputSize+=line.length;if(outputSize>limits.textBytes)fail('fileshare_preview_limit',413);output.push(line);};
  const seven=await SevenZip({print:capture,printErr:capture,stdin:()=>null});
  seven.FS.writeFile('/input',bytes);
  const code=seven.callMain(['l','-slt','-ba','-bd','-p-','--','/input']);
  const listing=output.join('\n');
  if(code!==0){if(/password|encrypted/i.test(listing))fail('fileshare_preview_encrypted');fail();}
  const entries=[];
  for(const block of listing.split(/\r?\n\r?\n/)){
    const fields=Object.fromEntries(block.split(/\r?\n/).filter(l=>l.includes(' = ')).map(l=>{const i=l.indexOf(' = ');return [l.slice(0,i),l.slice(i+3)];}));
    if(fields.Path)entries.push({name:fields.Path.slice(0,1024),size:Number(fields.Size)||0,directory:fields.Folder==='+'||fields.Attributes?.startsWith('D'),encrypted:fields.Encrypted==='+'});
  }
  return {kind:'archive',entries:entries.slice(0,1000),total:entries.length,truncated:entries.length>1000};
}
async function image() {
  let pipeline=sharp(bytes,{page,animated:false,limitInputPixels:80_000_000,sequentialRead:true});
  try{
    const info=await pipeline.metadata();if(page>=(info.pages||1))fail('fileshare_preview_page',400);
    const result=await pipeline.rotate().resize(1600,1600,{fit:'inside',withoutEnlargement:true}).timeout({seconds:10}).webp({quality:85}).toBuffer();
    return {kind:'image',src:'data:image/webp;base64,'+result.toString('base64'),pages:info.pages||1,index:page};
  }catch(error){
    if(error.code?.startsWith('fileshare_'))throw error;
    if(!/\.(heic|heif)$/i.test(filename)&&bytes.subarray(4,8).toString()!=='ftyp')throw error;
  }finally{pipeline.destroy();}
  const libheif=await require('libheif-js/wasm-bundle');
  const images=new libheif.HeifDecoder().decode(bytes);
  if(!images.length)fail();if(page>=images.length)fail('fileshare_preview_page',400);
  const selected=images[page],width=selected.get_width(),height=selected.get_height();
  if(!width||!height||width*height>80_000_000)fail('fileshare_preview_limit',413);
  const pixels=await new Promise((resolve,reject)=>selected.display({width,height,data:new Uint8ClampedArray(width*height*4)},v=>v?resolve(v.data):reject(new Error('decode failed'))));
  const result=await sharp(Buffer.from(pixels),{raw:{width,height,channels:4}}).rotate()
    .resize(1600,1600,{fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer();
  return {kind:'image',src:'data:image/webp;base64,'+result.toString('base64'),pages:images.length,index:page};
}

function indexText(value,locator) {
  boundedText(value);
  const segments=[];
  for(let start=0;start<value.length;start+=15800)segments.push({text:value.slice(start,start+16000),locator:{...locator,offset:start}});
  return segments;
}
async function indexPdf() {
  const {getDocument,OPS}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root=path.dirname(require.resolve('pdfjs-dist/package.json'));
  const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,enableXfa:false,
    disableFontFace:true,useSystemFonts:false,stopAtErrors:true,
    standardFontDataUrl:path.join(root,'standard_fonts').replaceAll('\\','/')+'/'});
  let doc;
  try {
    doc=await task.promise;
    if(doc.numPages>limits.pages)fail('fileshare_preview_limit',413);
    if(page>=doc.numPages)fail('fileshare_preview_page',400);
    const source=await doc.getPage(page+1),content=await source.getTextContent();
    const value=content.items.map(item=>item.str+(item.hasEOL?'\n':' ')).join('').trim();
    const operators=await source.getOperatorList();
    const raster=operators.fnArray.some(code=>[OPS.paintImageXObject,OPS.paintInlineImageXObject,OPS.paintImageMaskXObject].includes(code));
    const ocr_images=[];
    if(!value||raster) {
      const {createCanvas}=await import('@napi-rs/canvas');
      const initial=source.getViewport({scale:1}),scale=Math.min(2,2000/Math.max(initial.width,initial.height));
      const viewport=source.getViewport({scale}),canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      await source.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      const image=await sharp(canvas.toBuffer('image/png'),{limitInputPixels:8_000_000}).jpeg({quality:85}).toBuffer();
      ocr_images.push({bytes_base64:image.toString('base64'),filename:'page.jpg',locator:{kind:'page',page:page+1}});
    }
    return {segments:indexText(value,{kind:'page',page:page+1}),ocr_images,pages:doc.numPages};
  } finally {await task.destroy();}
}
async function indexPage(kind) {
  if(kind==='pdf')return indexPdf();
  if(kind==='text') {
    const value=bytes[0]===0xff&&bytes[1]===0xfe?bytes.subarray(2).toString('utf16le'):bytes.toString('utf8').replace(/^\ufeff/,'');
    return {segments:indexText(value,{kind:'text'}),pages:1};
  }
  if(kind==='image'||kind==='image-converted') {
    const result=await image();
    return {segments:[],pages:result.pages,ocr_images:[{bytes_base64:result.src.split(',')[1],filename:'image.webp',
      locator:{kind:result.pages>1?'page':'image',...(result.pages>1?{page:page+1}:{})}}]};
  }
  if(kind==='document') {
    if(bytes.subarray(0,2).toString()==='PK') {
      await inspectWordPackage(bytes,{filename:'index.docx'});
      const result=await mammoth.extractRawText({buffer:bytes});
      return {segments:indexText(result.value,{kind:'text'}),pages:1};
    }
    const result=await word();return {segments:indexText(result.text,{kind:'text'}),pages:1};
  }
  if(kind==='workbook') {
    const result=await workbook(),segments=[];
    for(const [r,row]of result.rows.entries())for(const [c,value]of row.entries())if(value)
      segments.push({text:value,locator:{kind:'cell',page:page+1,sheet:result.names[page],
        cell:XLSX.utils.encode_cell({r:result.start_row+r,c:result.start_column+c})}});
    return {segments,pages:result.names.length,truncated:result.truncated};
  }
  if(kind==='slides') {
    const result=await slides();return {segments:indexText(result.slides[0].text,{kind:'slide',page:page+1}),pages:result.pages};
  }
  if(kind==='archive') {
    const result=await archive();
    if(result.kind==='html')return {segments:indexText(result.html.replace(/<[^>]*>/g,' '),{kind:'text'}),pages:1};
    if(result.kind==='workbook')return indexPage('workbook');
    if(result.kind==='slides')return indexPage('slides');
    return {segments:result.entries.map(entry=>({text:entry.name,locator:{kind:'entry',entry:entry.name}})),pages:1,truncated:result.truncated};
  }
  if(kind==='web') {
    const value=bytes.toString('utf8').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
      .replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|amp|lt|gt|quot|apos);/g,value=>({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"}[value]));
    return {segments:indexText(value,{kind:'text'}),pages:1};
  }
  fail('fileshare_preview_unsupported',415);
}

try {
  const kind=detectKind();
  let preview;
  if(workerData.operation==='index')preview=await indexPage(kind);
  else if(kind==='pdf')preview={kind:'pdf'};
  else if(kind==='document')preview=await word();
  else if(kind==='workbook')preview=await workbook();
  else if(kind==='slides')preview=await slides();
  else if(kind==='archive')preview=await archive();
  else if(kind==='image-converted')preview=await image();
  else if(kind==='web')preview={kind:'html',html:boundedText(bytes.toString('utf8')),simplified:false};
  else if(kind==='text')preview={kind:'text',text:bytes.subarray(0,limits.textBytes).toString('utf8'),truncated:bytes.length>limits.textBytes};
  else fail('fileshare_preview_unsupported',415);
  parentPort.postMessage({ok:true,preview});
} catch(error) {
  let code=error.code?.startsWith('fileshare_preview_')?error.code
    : /encrypt|password|crypt/i.test(String(error.code||'')+' '+String(error.message||''))?'fileshare_preview_encrypted'
    : error.status===413?'fileshare_preview_limit':'fileshare_preview_invalid';
  parentPort.postMessage({ok:false,code,status:error.status||422});
}
