// Bundle the pinned reader's worker, CMaps and fonts locally. No CDN fallback.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
export function filesharePdfAssets() {
  const root=path.dirname(require.resolve('pdfjs-dist/package.json'));
  const assets=new Map();
  for(const folder of ['cmaps','standard_fonts','wasm','iccs']) {
    const base=path.join(root,folder);
    if(!fs.existsSync(base))continue;
    for(const name of fs.readdirSync(base)){
      const source=path.join(base,name);
      if(fs.statSync(source).isFile())assets.set(folder+'/'+name,source);
    }
  }
  assets.set('pdf.worker.min.mjs',path.join(root,'build','pdf.worker.min.mjs'));
  assets.set('LICENSE',path.join(root,'LICENSE'));
  return {
    name:'fileshare-local-pdf-assets',
    generateBundle(){for(const [name,source]of assets)this.emitFile({type:'asset',fileName:'fileshare-pdf-assets/'+name,source:fs.readFileSync(source)});},
    configureServer(server){
      server.middlewares.use('/fileshare-pdf-assets/',(req,res,next)=>{
        const name=req.url.split('?')[0].replace(/^\//,'');
        const source=assets.get(name);if(!source)return next();
        res.setHeader('Content-Type',name.endsWith('.mjs')?'text/javascript':name.endsWith('.wasm')?'application/wasm':'application/octet-stream');
        fs.createReadStream(source).pipe(res);
      });
    },
  };
}
