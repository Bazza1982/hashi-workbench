import JSZip from 'jszip';
import fs from 'node:fs';
import SevenZip from '7z-wasm';
import * as XLSX from 'xlsx';

import { createSyntheticDocxFixture } from './word_test_fixture.js';

export async function fileSharePreviewFixtures() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Item','Amount'],['Preview value',42]]), 'Accounts');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Second worksheet']]), 'Notes');
  const zip = new JSZip();
  zip.file('folder/readme.txt','Archive contents'); zip.file('table.csv','value,42');
  const slides = new JSZip();
  slides.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>');
  slides.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="2" r:id="second"/><p:sldId id="1" r:id="first"/></p:sldIdLst></p:presentation>');
  slides.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="first" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  for (const [n,text] of [[1,'Second visible slide'],[2,'First visible slide']]) {
    slides.file('ppt/slides/slide'+n+'.xml','<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>'+text+'</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  }
  const seven=await SevenZip({noInitialRun:true,print:()=>{},printErr:()=>{}});
  seven.FS.writeFile('/readme.txt','Seven Zip actual contents');
  if(seven.callMain(['a','-t7z','/test.7z','/readme.txt','-bd'])!==0)throw new Error('Fixture archive creation failed');
  const heicFixture = new URL('../tests/fixtures/fileshare/reference.heic', import.meta.url);
  const heic = fs.existsSync(heicFixture) ? { 'image.heic': fs.readFileSync(heicFixture) } : {};
  return {
    'archive.7z':Buffer.from(seven.FS.readFile('/test.7z')),
    'document.rtf':Buffer.from('{\\rtf1\\ansi Readable RTF preview\\par Second paragraph}'),
    'legacy.ppt':syntheticLegacyPpt(),
    ...heic,
    'legacy.doc':fs.readFileSync(new URL('../tests/fixtures/fileshare/reference.doc',import.meta.url)),
    'document.docx':await createSyntheticDocxFixture({features:false}),
    'workbook.xlsx':XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),
    'legacy.xls':XLSX.write(workbook,{type:'buffer',bookType:'biff8'}),
    'slides.pptx':await slides.generateAsync({type:'nodebuffer'}),
    'archive.zip':await zip.generateAsync({type:'nodebuffer'}),
    'image.tiff':syntheticTiff(),
    'page.html':Buffer.from('<!doctype html><html><body><h1>HTML preview heading</h1><p>Readable local page</p><script>parent.postMessage("BAD_SCRIPT","*")</script><img src="https://external.invalid/tracker"><form action="/api/fileshare/files"><input name="bad"></form></body></html>'),
    'drawing.svg':Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#336699"/><text x="10" y="60" fill="white">SVG preview</text><script>parent.postMessage("BAD_SCRIPT","*")</script></svg>'),
  };
}
export function syntheticPdf() {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for(const text of ['Real PDF page content','Second PDF page content']){
    const stream='BT /F1 24 Tf 30 100 Td ('+text+') Tj ET',number=objects.length+1;
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(number+1)+' 0 R >>');
    objects.push('<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
  }
  let pdf='%PDF-1.4\n';const offsets=[];for(const [i,obj] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}
  const start=Buffer.byteLength(pdf),count=objects.length+1;
  pdf+='xref\n0 '+count+'\n0000000000 65535 f \n'+offsets.map(v=>String(v).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+count+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF';
  return Buffer.from(pdf);
}

export function syntheticLegacyPpt() {
  const record=(type,body,container=false)=>{const header=Buffer.alloc(8);header.writeUInt16LE(container?15:0,0);header.writeUInt16LE(type,2);header.writeUInt32LE(body.length,4);return Buffer.concat([header,body]);};
  const text=record(4000,Buffer.from('Legacy PowerPoint current slide','utf16le'));
  const persistAtom=record(1011,Buffer.alloc(20));
  const list=record(4080,Buffer.concat([persistAtom,text]),true);
  const document=record(1000,list,true);
  const stale=record(1000,record(4080,Buffer.concat([persistAtom,record(4000,Buffer.from('Obsolete slide must not appear','utf16le'))]),true),true);
  const directoryOffset=stale.length+document.length;
  const directoryData=Buffer.alloc(8);directoryData.writeUInt32LE((1<<20)|1,0);directoryData.writeUInt32LE(stale.length,4);
  const directory=record(6002,directoryData),editOffset=directoryOffset+directory.length;
  const editData=Buffer.alloc(28);editData.writeUInt32LE(directoryOffset,12);editData.writeUInt32LE(1,16);
  const edit=record(4085,editData),user=Buffer.alloc(32);user.writeUInt32LE(editOffset,16);
  const cfb=XLSX.CFB.utils.cfb_new();XLSX.CFB.utils.cfb_add(cfb,'PowerPoint Document',Buffer.concat([stale,document,directory,edit]));XLSX.CFB.utils.cfb_add(cfb,'Current User',user);
  return XLSX.CFB.write(cfb,{type:'buffer'});
}

export function syntheticTiff() {
  const width=32,height=20,ifdLength=126,pageBytes=ifdLength+6+width*height*3,total=8+pageBytes*2;
  const output=Buffer.alloc(total);output.write('II',0);output.writeUInt16LE(42,2);output.writeUInt32LE(8,4);
  for(let page=0;page<2;page++){
    const start=8+pageBytes*page,bits=start+ifdLength,pixels=bits+6;output.writeUInt16LE(10,start);
    const tags=[[256,4,1,width],[257,4,1,height],[258,3,3,bits],[259,3,1,1],[262,3,1,2],[273,4,1,pixels],[277,3,1,3],[278,4,1,height],[279,4,1,width*height*3],[284,3,1,1]];
    for(const [i,[tag,type,count,value]]of tags.entries()){
      const at=start+2+i*12;output.writeUInt16LE(tag,at);output.writeUInt16LE(type,at+2);output.writeUInt32LE(count,at+4);output.writeUInt32LE(value,at+8);
    }
    output.writeUInt32LE(page===0?start+pageBytes:0,start+122);
    for(let n=0;n<3;n++)output.writeUInt16LE(8,bits+n*2);
    for(let n=0;n<width*height;n++){output[pixels+n*3]=page?180:40;output[pixels+n*3+1]=100;output[pixels+n*3+2]=page?40:180;}
  }
  return output;
}
