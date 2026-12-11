// Only explicit device copies can register Blob URLs. Server descriptors cannot provide URLs.
const localContent=new Map();
export function removeFileShareDeviceContent(id){const value=localContent.get(id);if(value)URL.revokeObjectURL(value.url);localContent.delete(id);}
export function releaseFileShareDeviceContent(){for(const id of localContent.keys())removeFileShareDeviceContent(id);}
export function retainFileShareDeviceContent(ids){const keep=new Set(ids);for(const id of localContent.keys())if(!keep.has(id))removeFileShareDeviceContent(id);}
export function registerFileShareDeviceContent(id,blob,version=''){if(!(blob instanceof Blob))throw new TypeError('Expected a device Blob');const old=localContent.get(id);if(old&&old.version===version)return old.url;removeFileShareDeviceContent(id);const url=URL.createObjectURL(blob);localContent.set(id,{url,version,blob});return url;}
export const fileShareDeviceContentUrl=id=>localContent.get(id)?.url||'';
export const fileShareDeviceContentVersion=id=>localContent.get(id)?.version||'';
export const fileShareDeviceContentBlob=id=>localContent.get(id)?.blob||null;
