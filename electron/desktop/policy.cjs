'use strict';
function context(value = {}) {
  const text = (key, max=256) => String(value[key] || '').slice(0,max);
  return { connection_id:text('connection_id'), remote_url:text('remote_url',2048),
    authorization_namespace:text('authorization_namespace',256),
    authenticated_instance_id:text('authenticated_instance_id',64).trim().toLowerCase(),
    connection_epoch:Number.isSafeInteger(value.connection_epoch)&&value.connection_epoch>=0?value.connection_epoch:null,
    agent_id:text('agent_id'), agent_label:text('agent_label'), session_id:text('session_id'),
    context_generation:Number.isSafeInteger(value.context_generation)&&value.context_generation>0?value.context_generation:null,
    language:/^(en|ja|zh-CN|zh-TW|ko|de|fr|ru|ar)$/.test(text('language',24))?text('language',24):'en',
    task_state:['idle','working','thinking','listening','waiting_for_approval','completed','error'].includes(value.task_state)?value.task_state:'idle' };
}
function connectionKey(value) { return [value.connection_id,value.remote_url,value.authorization_namespace,
  value.authenticated_instance_id,value.connection_epoch??''].join('\0'); }
function key(value) { return [connectionKey(value),value.agent_id,value.session_id,value.context_generation??''].join('\0'); }
function requestHeaders(value) {
  if (!value.connection_id || !value.remote_url || !value.authorization_namespace
      || !value.authenticated_instance_id || !Number.isSafeInteger(value.connection_epoch)
      || value.connection_epoch < 0) {
    throw Object.assign(new Error('desktop_connection_scope_required'), {code:'desktop_connection_scope_required'});
  }
  return {
    'x-workbench-connection-id':value.connection_id,
    'x-workbench-connection-url':value.remote_url,
    'x-workbench-authorization-namespace':value.authorization_namespace,
    'x-workbench-instance-id':value.authenticated_instance_id,
    'x-workbench-connection-epoch':String(value.connection_epoch),
  };
}
function assertHandoff(bindings, action, raw, generation) {
  const args = raw && typeof raw === 'object' ? raw : {};
  if (args._browser_instance_id !== generation) throw Object.assign(new Error('browser_generation_changed'), {code:'browser_generation_changed'});
  const binding = bindings.get(String(args.handoff_id || ''));
  if (!binding || !Number.isFinite(binding.expires_at) || binding.expires_at <= Date.now()) throw Object.assign(new Error('browser_handoff_required'), {code:'browser_handoff_required'});
  const audit = args._audit || {};
  if (String(audit.instance_id || '').toUpperCase() !== String(binding.instance_id).toUpperCase()
    || audit.agent_name !== binding.agent_id || audit.session_id !== binding.session_id
    || args.tab_id !== binding.tab_id) {
    throw Object.assign(new Error('browser_handoff_scope_mismatch'), {code:'browser_handoff_scope_mismatch'});
  }
  // The accepted HASHI request is a stronger boundary than whichever Session is
  // currently visible. Another turn cannot inherit this browser permission.
  if (!binding.request_id || audit.request_id !== binding.request_id) {
    throw Object.assign(new Error('browser_handoff_request_mismatch'), {code:'browser_handoff_request_mismatch'});
  }
  return binding;
}
function safePreferences(previous, update = {}) {
  // Workbench is a resident desktop shell. Window close/minimize only changes
  // its visible surface; leaving the application is an explicit tray action.
  // Keep the legacy field in snapshots/settings for compatibility, but never
  // allow old persisted data or renderer input to disable the resident tray.
  const next={...previous,keepRunning:true};
  for(const name of ['companionEnabled','notifications']) if(typeof update[name]==='boolean') next[name]=update[name];
  return next;
}
function safeDiagnostic(value) {
  // Never export worker command lines, paths, profile content, cookies, keys or
  // transient task text. A support bundle can be explicitly designed separately.
  return {schema_version:1,component:'workbench-desktop',version:value.version,
    platform:process.platform,browser_available:value.browser_available===true,
    browser_open:value.browser_open===true,worker_running:value.worker_running===true,
    worker_error:String(value.worker_error||'').replace(/[\r\n]/g,' ').slice(0,120),
    connection_id:value.connection_id||null};
}
module.exports={context,key,connectionKey,requestHeaders,assertHandoff,safePreferences,safeDiagnostic};
