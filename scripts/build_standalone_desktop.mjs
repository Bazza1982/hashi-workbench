// Produce the Workbench-owned Windows sidecar as a release artifact.
// Downloads occur at build time only; the installed product never downloads a runtime.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.platform!=='win32' || process.arch!=='x64') process.exit(0);
const cache=path.join(root,'.package-build','desktop-inputs');
const output=path.join(root,'.package-build','desktop-runtime');
const python=path.join(output,'python-3.14.10');
await fs.mkdir(cache,{recursive:true});
await fs.mkdir(output,{recursive:true});

const artifacts=[
  {name:'python-3.14.10-embed-amd64.zip',
    url:'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip',
    sha:'90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'},
  {name:'pillow-13.0.0-cp314-cp314-win_amd64.whl',
    url:'https://files.pythonhosted.org/packages/50/e2/7ad17747517e4c813dca78257d6bb593466f8231baf1384bc98d92745edb/pillow-13.0.0-cp314-cp314-win_amd64.whl',
    sha:'f7cbb7a64e7ec664775195e4f81923bc8a93d9451b963f844e59118f63147a7a'},
  {name:'av-16.1.0-cp314-cp314-win_amd64.whl',
    url:'https://files.pythonhosted.org/packages/1c/cf/d32bc6bbbcf60b65f6510c54690ed3ae1c4ca5d9fafbce835b6056858686/av-16.1.0-cp314-cp314-win_amd64.whl',
    sha:'53585986fd431cd436f290fba662cfb44d9494fbc2949a183de00acc5b33fa88'},
];
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
async function obtain(item){
  const file=path.join(cache,item.name);
  let data;
  try { data=await fs.readFile(file); } catch(error) { if(error.code!=='ENOENT')throw error; }
  if(data && digest(data)!==item.sha)throw new Error('Desktop runtime cache checksum mismatch: '+item.name);
  if(!data){
    const response=await fetch(item.url,{signal:AbortSignal.timeout(90000)});
    if(!response.ok)throw new Error('Desktop runtime download failed: '+response.status);
    data=Buffer.from(await response.arrayBuffer());
    if(digest(data)!==item.sha)throw new Error('Desktop runtime download checksum mismatch: '+item.name);
    await fs.writeFile(file,data,{flag:'wx'});
  }
  return data;
}
async function extract(data,destination,accept=()=>true){
  const zip=await JSZip.loadAsync(data,{checkCRC32:true});
  for(const [name,entry] of Object.entries(zip.files)){
    if(entry.dir || !accept(name))continue;
    if(name!==entry.unsafeOriginalName || name.includes(String.fromCharCode(92)) || path.posix.isAbsolute(name)
        || name.split('/').some(part=>part==='..' || part==='')) throw new Error('Unsafe desktop runtime archive entry');
    const target=path.join(destination,...name.split('/'));
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,await entry.async('nodebuffer'));
  }
}
const [pythonZip,pillowWheel,avWheel]=await Promise.all(artifacts.map(obtain));
await extract(pythonZip,python);
await extract(pillowWheel,path.join(python,'Lib','site-packages'),
  name=>name.startsWith('PIL/') || name.startsWith('pillow-13.0.0.dist-info/'));
await extract(avWheel,path.join(python,'Lib','site-packages'),
  name=>['av/', 'av.libs/', 'av-16.1.0.dist-info/'].some(prefix=>name.startsWith(prefix)));
await fs.writeFile(path.join(python,'python314._pth'),'python314.zip\r\n.\r\nLib\\site-packages\r\n');
const compiler=path.join(process.env.WINDIR || 'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
execFileSync(compiler,['/nologo','/target:exe','/r:System.Drawing.dll','/r:System.Web.Extensions.dll',
  '/r:System.Windows.Forms.dll','/out:'+path.join(output,'host.exe'),path.join(root,'standalone_desktop','host.cs')],
  {stdio:'inherit',windowsHide:true});
const { desktopRuntimePaths }=await import('../server/standalone_desktop_worker.js');
const { shouldInstallProtectedRuntime }=await import('./desktop_runtime_install_policy.mjs');
const { persistPayloadForLiveTree }=await import('./desktop_payload_handover.mjs');
const paths=desktopRuntimePaths(root,'');
// A self-update build runs inside a disposable staging clone: it produces the
// payload, and the protected generation is installed from the LIVE tree after
// the cutover. Installing here would publish a generation for the clone's
// digest and could abort the update on a permission or "directory in use"
// failure before any of it can be recorded as non-fatal.
if(shouldInstallProtectedRuntime(process.env,{root})){
  try {
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts','install_standalone_desktop.ps1'),
        '-Source',paths.source,'-Runtime',paths.built,'-Digest',paths.digest],{stdio:'inherit',windowsHide:true});
  } catch(error) {
    if(error.status!==10)throw error;
    console.log('Desktop runtime built for an unprivileged application; protected service installation requires an administrator.');
  }
  console.log('Built Workbench standalone desktop runtime.');
} else {
  // The clone this build runs in is deleted when the release is announced, and
  // the updater performing a first upgrade carries nothing but `dist` and
  // `node_modules` across the cutover. Hand the runtime tree to the live tree
  // now, so the post-cutover install (or the service's own self-heal, when the
  // updater predates it) still has an installer input. Non-fatal by design: a
  // desktop payload problem must never abort a Workbench update.
  const handover=persistPayloadForLiveTree({root,payload:output});
  console.log(handover.stored
    ? 'Built Workbench standalone desktop runtime payload and persisted it for the live tree; protected installation is deferred to cutover.'
    : `Built Workbench standalone desktop runtime payload; protected installation is deferred to cutover (live handover: ${handover.reason}).`);
}
