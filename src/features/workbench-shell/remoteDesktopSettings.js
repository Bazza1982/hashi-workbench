import { useCallback, useEffect, useRef, useState } from 'react';

const emptyDesktopSettings = {
  enabled:false,
  ready:false,
  preparing:false,
  error_code:'',
  revision:0,
  loading:true,
  saving:false,
  request_error:'',
};

async function readJson(response) {
  const body=await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true) {
    const error=Object.assign(new Error(body.error_code || 'desktop_setting_request_failed'),{
      code:body.error_code || 'desktop_setting_request_failed',
      status:response.status,
      settings:body.settings,
    });
    throw error;
  }
  return body;
}

export function mergeRemoteDesktopSettings(current, next) {
  if (!Number.isSafeInteger(next?.revision)
      || (Number.isSafeInteger(current?.revision) && next.revision < current.revision)) {
    return current;
  }
  return {
    ...current,...next,
    loading:false,saving:false,request_error:'',
  };
}

export function useRemoteDesktopSettings({
  read = readRemoteDesktopSettings,
  write = writeRemoteDesktopSettings,
} = {}) {
  const [settings,setSettings]=useState(emptyDesktopSettings);
  const mutation=useRef({ active:false,generation:0 });
  const load=useCallback(async ({ signal } = {}) => {
    const started={ ...mutation.current };
    const stale=() => started.active || mutation.current.active
      || started.generation !== mutation.current.generation;
    try {
      const next=await read({ signal });
      setSettings(current => stale() ? current : mergeRemoteDesktopSettings(current,next));
      return next;
    } catch (error) {
      if (error?.name === 'AbortError') return null;
      setSettings(current => stale() ? current : ({ ...current,loading:false,saving:false,
        request_error:error?.code || 'desktop_setting_request_failed' }));
      return null;
    }
  },[read]);
  useEffect(() => {
    const controller=new AbortController();
    void load({ signal:controller.signal });
    return () => controller.abort();
  },[load]);
  useEffect(() => {
    if (!settings.preparing || settings.saving) return undefined;
    const timer=setTimeout(() => { void load(); },1200);
    return () => clearTimeout(timer);
  },[settings.preparing,settings.saving,load]);
  const setEnabled=useCallback(async enabled => {
    if (settings.loading || settings.saving || mutation.current.active) return;
    const generation=mutation.current.generation + 1;
    mutation.current={ active:true,generation };
    setSettings(current => ({ ...current,saving:true,request_error:'' }));
    try {
      const next=await write(enabled,settings.revision);
      setSettings(current => mergeRemoteDesktopSettings(current,next));
    } catch (error) {
      setSettings(current => ({ ...current,...(error?.settings || {}),
        loading:false,saving:false,request_error:error?.code || 'desktop_setting_request_failed' }));
    } finally {
      if (mutation.current.generation === generation) mutation.current={ active:false,generation };
    }
  },[settings.loading,settings.saving,settings.revision,write]);
  return { ...settings,setEnabled,reload:load };
}

export async function readRemoteDesktopSettings({
  fetchImpl=globalThis.fetch,
  signal,
} = {}) {
  return readJson(await fetchImpl('/api/remotedesktop/settings',{
    cache:'no-store',
    signal,
  }));
}

export async function writeRemoteDesktopSettings(enabled, expectedRevision, {
  fetchImpl=globalThis.fetch,
  signal,
} = {}) {
  return readJson(await fetchImpl('/api/remotedesktop/settings',{
    method:'PATCH',
    cache:'no-store',
    headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify({ enabled,expected_revision:expectedRevision }),
    signal,
  }));
}
