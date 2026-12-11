/** Hands a fetched body to the browser as a file. */
export function saveBlob(blob,name) {
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=name||'download';document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
/** Fetches first and only then saves: a refusal must be reported in place, never by navigating the page to
 *  it, because an installed (PWA) window has no way back from a bare JSON body. Every download in the library
 *  (list rows, previews and the player's failure notice) goes through this one path. */
export async function fetchSave(url,name,init) {
  // An entry without a content URL must not be fetched as an empty string: that would save the page itself.
  if(!url)throw new Error('download_failed');
  const response=await fetch(url,{credentials:'same-origin',...(init||{})});
  if(!response.ok){let detail='';try{const data=await response.json();detail=data?.message||data?.error||'';}catch{}throw new Error(detail||'download_failed');}
  saveBlob(await response.blob(),name);
}
