import createDOMPurify from 'dompurify';

export function fileSharePreviewMessage(code,status,text) {
  if(status===403)return text.previewDenied;
  if(status===413||code==='fileshare_preview_limit')return text.previewLimit;
  if(code==='fileshare_preview_encrypted')return text.previewEncrypted;
  if(code==='fileshare_preview_busy')return text.previewBusy;
  if(code==='fileshare_preview_timeout')return text.previewTimeout;
  if(code==='fileshare_preview_unsupported')return text.previewFailed;
  return text.previewInvalid;
}
export function isolatedFileShareHtml(source,window) {
  const purifier=createDOMPurify(window);
  purifier.addHook('uponSanitizeAttribute',(node,data)=>{
    if(['href','xlink:href'].includes(data.attrName))data.keepAttr=String(data.attrValue).startsWith('#');
    if(data.attrName==='src')data.keepAttr=/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(data.attrValue);
  });
  const clean=purifier.sanitize(source,{
    USE_PROFILES:{html:true,svg:true},
    FORBID_TAGS:['script','iframe','object','embed','link','base','meta','form','input','button','select','textarea','video','audio','source','foreignobject','animate','set','animatemotion','animatetransform'],
    FORBID_ATTR:['srcset','action','formaction','target','nonce','integrity'],
  });
  const csp="default-src 'none'; script-src 'none'; connect-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><style>body{margin:24px;color:#222;background:#fff;font:16px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #aaa;padding:6px}</style></head><body>'+clean+'</body></html>';
}
