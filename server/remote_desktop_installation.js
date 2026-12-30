import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedLocalHostIdentity, refreshLocalHostIdentity } from './local_host_identity.js';
import { writeDurableFile } from './state_file_durability.js';

const fail = code => { throw Object.assign(new Error(code), { code, status:503 }); };
const settingError = (code, status) => Object.assign(new Error(code), { code, status });

// Bounded binding re-verification: targets requests refresh the pinned
// binding at most once per window; frames and other steady-state operations
// never trigger upstream discovery requests.
const BINDING_VERIFY_INTERVAL_MS = 2000;

function normaliseStoredConfig(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (stored.schema_version === 1 && typeof stored.enabled === 'boolean') {
    // Schema 1 had no human-facing switch, but enabled=false may represent an
    // explicit deployment policy. Preserve it instead of broadening access.
    return {
      schema_version: 2,
      enabled: stored.enabled,
      user_selected: false,
      revision: 0,
      binding: stored.binding || null,
    };
  }
  if (stored.schema_version !== 2
      || typeof stored.enabled !== 'boolean'
      || typeof stored.user_selected !== 'boolean'
      || !Number.isSafeInteger(stored.revision)
      || stored.revision < 0) {
    throw new Error('invalid desktop settings');
  }
  return {
    schema_version: 2,
    enabled: stored.enabled,
    user_selected: stored.user_selected,
    revision: stored.revision,
    binding: stored.binding || null,
  };
}

function normaliseStoredIntent(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (stored.schema_version !== 2
      || typeof stored.enabled !== 'boolean'
      || typeof stored.user_selected !== 'boolean'
      || !Number.isSafeInteger(stored.revision)
      || stored.revision < 0) return null;
  return { schema_version:2, enabled:stored.enabled, user_selected:stored.user_selected, revision:stored.revision };
}

// HASHI #175 pins desktop targets by (instance_id, device_id, user_session_id).
// capability_id and worker_generation may legitimately change across a worker
// restart inside the same Windows session; they are refreshed in place but
// never used to substitute another user session or another HASHI instance.
const sameSessionIdentity = (a, b) => Boolean(a && b)
  && String(a.instance_id || '').toLowerCase() === String(b.instance_id || '').toLowerCase()
  && (a.device_id ?? null) === (b.device_id ?? null)
  && (a.user_session_id ?? null) === (b.user_session_id ?? null);
const sameTargetValue = (a, b) => ['instance_id','capability_id','device_id','user_session_id',
  'worker_generation','physical_host_id','interactive_session_id']
  .every(field => (a[field] ?? null) === (b[field] ?? null));

export class RemoteDesktopInstallation {
  constructor({ registry, gateway, env = process.env, hostIdentity, hostIdentityAsync, platform = process.platform }) {
    this.registry=registry; this.gateway=gateway; this.platform=platform;
    // Sync identity reads are memory-only (cachedLocalHostIdentity); OS
    // identity refreshes go through the asynchronous, coalesced
    // refreshLocalHostIdentity. A caller-supplied synchronous hostIdentity
    // keeps working unchanged: async refreshes simply resolve through it.
    this.hostIdentity=hostIdentity || cachedLocalHostIdentity;
    this.hostIdentityAsync=hostIdentityAsync
      || (hostIdentity ? (options) => Promise.resolve(this.hostIdentity(options)) : refreshLocalHostIdentity);
    this.generation=0;
    this.refreshPromise=null;
    this.bindingVerifiedAt=0;
    const root = env.HASHI_WORKBENCH_STATE_DIR || path.join(env.LOCALAPPDATA || os.homedir(),'HASHI','Workbench','state');
    this.pathname=path.join(root,'desktop-installation.json');
    // The intent marker is the recoverable stored state for the user's
    // explicit enable/disable choice. It survives corruption or loss of the
    // main settings file, so an explicit opt-out is never silently re-enabled
    // by a fallback default.
    this.intentPathname=path.join(root,'desktop-installation.intent.json');
    const defaults = () => ({
      schema_version:2,
      enabled:env.HASHI_WORKBENCH_DESKTOP === '0' ? false : platform === 'win32',
      user_selected:false,
      revision:0,
      binding:null,
    });
    let loaded;
    try { loaded=this.loadConfig(defaults); }
    catch {
      // Absolute last resort: desktop-settings persistence must never abort
      // Workbench server startup. Fail closed with the explicit recovery
      // status instead of the Windows default enabled:true.
      loaded={ config:{ schema_version:2, enabled:false, user_selected:false, revision:0, binding:null },
        error:'desktop_settings_recovery_required' };
    }
    this.config=loaded.config;
    if (loaded.error) this.error=loaded.error;
    if (!this.config.enabled && !this.error) this.error='desktop_disabled';
  }
  readFileState(file) {
    let raw;
    try { raw=fs.readFileSync(file,'utf8'); }
    catch (error) { return { kind: error.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
    try { return { kind:'json', value: JSON.parse(raw) }; }
    catch { return { kind:'unparseable' }; }
  }
  readIntent() {
    try { return normaliseStoredIntent(JSON.parse(fs.readFileSync(this.intentPathname,'utf8'))); }
    catch { return null; }
  }
  writeIntent(config = this.config, { tolerant = false } = {}) {
    try {
      fs.mkdirSync(path.dirname(this.intentPathname),{ recursive:true });
      const temporary=`${this.intentPathname}.${process.pid}.tmp`;
      writeDurableFile(temporary,`${JSON.stringify({ schema_version:2, enabled:config.enabled,
        user_selected:config.user_selected, revision:config.revision },null,2)}\n`);
      fs.renameSync(temporary,this.intentPathname);
      return true;
    } catch (error) {
      if (tolerant) return false;
      throw error;
    }
  }
  save(config = this.config, { tolerant = false } = {}) {
    try {
      fs.mkdirSync(path.dirname(this.pathname),{ recursive:true });
      const temporary=`${this.pathname}.${process.pid}.tmp`;
      writeDurableFile(temporary,`${JSON.stringify(config,null,2)}\n`);
      fs.renameSync(temporary,this.pathname);
    } catch (error) {
      if (tolerant) return false;
      throw error;
    }
    return this.writeIntent(config, { tolerant });
  }
  // Loads the main settings file together with the recoverable intent marker.
  // The classification is explicit: missing / unreadable / unparseable /
  // valid-JSON-with-invalid-schema all get deterministic handling, and an
  // existing invalid settings file never falls through to ordinary platform
  // defaults (which would silently re-enable an explicitly disabled desktop).
  loadConfig(defaults) {
    // Persistence during loading is best-effort: a desktop-settings I/O
    // failure must never escape the constructor and stop the whole Workbench
    // server from starting. Runtime mutations keep throwing so the settings
    // route still surfaces real persistence failures.
    const bestEffort={ tolerant:true };
    const main=this.readFileState(this.pathname);
    const intent=this.readIntent();
    if (main.kind === 'json') {
      const value=main.value;
      const normalised=value === null || typeof value !== 'object' ? null
        : (() => { try { return normaliseStoredConfig(value); } catch { return null; } })();
      if (normalised) {
        return this.reconcileMain(normalised, value.schema_version !== 2, intent, bestEffort);
      }
      // Valid JSON with an invalid schema or invalid types (including JSON
      // null, strings, numbers and booleans) counts as corrupt settings.
      if (intent) return this.restoreIntent(intent, bestEffort);
      return { config:{ schema_version:2, enabled:false, user_selected:false, revision:0, binding:null },
        error:'desktop_settings_recovery_required' };
    }
    if (main.kind === 'missing') {
      // No settings file yet. A surviving intent marker is authoritative
      // (the settings file was lost); otherwise this is a fresh install.
      if (intent) return this.restoreIntent(intent, bestEffort);
      const config=defaults();
      this.save(config, bestEffort);
      return { config, error:'' };
    }
    // Unreadable or unparseable settings: same corruption recovery. Prior
    // intent cannot be established means remain disabled with an explicit
    // recovery path through the existing settings route.
    if (intent) return this.restoreIntent(intent, bestEffort);
    return { config:{ schema_version:2, enabled:false, user_selected:false, revision:0, binding:null },
      error:'desktop_settings_recovery_required' };
  }
  restoreIntent(intent, { tolerant = false } = {}) {
    const config={ schema_version:2, enabled:intent.enabled, user_selected:intent.user_selected,
      revision:intent.revision, binding:null };
    this.save(config, { tolerant });
    return { config, error: config.enabled ? '' : 'desktop_disabled' };
  }
  // Reconciles a schema-valid main settings file with the intent marker.
  // Persistence order writes the main file first, so a newer main revision is
  // the completed explicit choice; a newer intent revision is authoritative
  // and is never overwritten with older settings. Equal-revision disagreements
  // (a partially completed persistence) resolve deterministically without
  // ever broadening desktop access: an explicit opt-out wins the tie.
  reconcileMain(normalised, migrated, intent, { tolerant = false } = {}) {
    if (!intent) {
      if (migrated) this.save(normalised, { tolerant });
      else this.writeIntent(normalised, { tolerant });
      return { config:normalised, error:'' };
    }
    if (intent.revision > normalised.revision) {
      const config={ schema_version:2, enabled:intent.enabled, user_selected:intent.user_selected,
        revision:intent.revision, binding: normalised.binding ?? null };
      this.save(config, { tolerant });
      return { config, error: config.enabled ? '' : 'desktop_disabled' };
    }
    if (intent.revision < normalised.revision) {
      if (migrated) this.save(normalised, { tolerant });
      else this.writeIntent(normalised, { tolerant });
      return { config:normalised, error:'' };
    }
    if (intent.enabled !== normalised.enabled || intent.user_selected !== normalised.user_selected) {
      const resolved={ ...normalised, enabled: normalised.enabled && intent.enabled,
        user_selected: normalised.user_selected || intent.user_selected };
      this.save(resolved, { tolerant });
      return { config:resolved, error: resolved.enabled ? '' : 'desktop_disabled' };
    }
    if (migrated) this.save(normalised, { tolerant });
    return { config:normalised, error:'' };
  }
  setEnabled(enabled, { expectedRevision } = {}) {
    if (typeof enabled !== 'boolean') throw settingError('desktop_setting_invalid', 400);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw settingError('desktop_setting_revision_required', 400);
    }
    if (!this.config) throw settingError('desktop_initialization_failed', 503);
    if (expectedRevision !== this.config.revision) {
      throw settingError('desktop_setting_revision_conflict', 409);
    }
    const next = {
      ...this.config,
      schema_version:2,
      enabled,
      user_selected:true,
      revision:this.config.revision + 1,
    };
    this.save(next);
    this.config=next;
    this.generation += 1;
    this.ready=null;
    this.error=enabled ? '' : 'desktop_disabled';
    return this.status();
  }
  async prepare({ force = false } = {}) {
    const generation=this.generation;
    if (this.pending && this.pendingGeneration === generation) return this.pending;
    if (!force && this.ready && this.config?.enabled) return this.ready;
    const attempt=this.discover().then(result => {
      if (generation !== this.generation || !this.config?.enabled) fail('desktop_disabled');
      this.ready=result; this.error=''; this.errorDetail=''; return result;
    }).catch(error => {
      if (generation === this.generation) {
        this.ready=null;
        this.error=error.code || 'desktop_initialization_failed';
        // Carry the worker's diagnostic (digest, fault, installer exit code)
        // through to /api/remotedesktop/status so a 503 can be explained
        // instead of only named. Bounded and secret-free by construction.
        this.errorDetail = String(error?.detail ? JSON.stringify(error.detail) : (error?.message || '')).slice(0, 400);
      }
      throw error;
    }).finally(() => {
      if (this.pending === attempt) {
        this.pending=null;
        this.pendingGeneration=null;
      }
    });
    this.pending=attempt;
    this.pendingGeneration=generation;
    return attempt;
  }
  async discover() {
    if (!this.config) fail('desktop_initialization_failed');
    if (!this.config.enabled) fail('desktop_disabled');
    if (this.platform !== 'win32') fail('desktop_platform_unsupported');
    // Asynchronous, coalesced OS identity query: discovery never blocks the
    // event loop on a synchronous PowerShell call.
    const local=await this.hostIdentityAsync({ refreshSession:true, force:true });
    if (!local.physical_host_id) fail('desktop_host_identity_unavailable');
    if (!local.interactive_session_id) fail('desktop_not_logged_in');
    const pinned=this.config.binding;
    if (pinned && pinned.physical_host_id !== local.physical_host_id) fail('desktop_host_identity_changed');
    const candidates=[]; const failures=[];
    const connections=this.registry.list().filter(item => item.enabled);
    const commit = chosen => {
      const next={ ...this.config,binding:{ physical_host_id:local.physical_host_id,
        interactive_session_id:local.interactive_session_id, connection_id:chosen.connection.id,
        remote_url:chosen.connection.remote_url, instance_id:chosen.instanceId } };
      this.save(next);
      this.config=next;
      return chosen;
    };
    // Discovery reads existing registrations only: no captures or control leases.
    const scan = async selected => {
    for (let offset=0; offset<selected.length; offset+=4) {
      const group=await Promise.allSettled(selected.slice(offset,offset+4).map(async connection => {
        try {
        const proof=await this.gateway.probe(connection.id,{ signal:AbortSignal.timeout(4500) });
        const instanceId=String(proof.instance?.instance_id || '').toLowerCase();
        if (!proof.online && ![401,403].includes(proof.status)) fail('desktop_connection_unavailable');
        if (!proof.authenticated || !instanceId) fail('desktop_auth_required');
        const response=await this.gateway.request('/api/v1/desktop/operation',{ method:'POST',
          headers:{ 'Content-Type':'application/json' }, signal:AbortSignal.timeout(4500),
          body:JSON.stringify({ operation:'targets',client_id:'workbench-desktop-installation' }) },connection.id);
        const result=await response.json();
        if (!response.ok || result.ok !== true) throw Object.assign(new Error(result.error_code || 'desktop_worker_unavailable'),{ code:result.error_code });
        for (const target of result.targets || []) {
          if (String(target.instance_id || '').toLowerCase() !== instanceId
              || target.physical_host_id !== local.physical_host_id || target.interactive_session_id !== local.interactive_session_id) continue;
          candidates.push({ connection:{ ...connection },target,instanceId });
        }
        } catch (error) {
          throw Object.assign(error,{ connection_id:connection.id });
        }
      }));
      failures.push(...group.filter(item => item.status === 'rejected').map(item => ({
        connection_id:item.reason?.connection_id, code:item.reason?.code,
      })));
    }
    };
    // A verified saved route should not wait for unrelated computers to time out.
    const bound=connections.find(item => item.id === pinned?.connection_id && item.remote_url === pinned.remote_url);
    if (bound) {
      await scan([bound]);
      if (candidates.length) return commit(candidates[0]);
    }
    await scan(connections.filter(item => item.id !== bound?.id));
    if (!candidates.length) {
      // Only the bound desktop can speak for its policy. Other instances do not.
      const failure=failures.find(item => item.connection_id === pinned?.connection_id);
      if (failure?.code === 'desktop_disabled') fail('desktop_backend_disabled');
      if (['desktop_connection_unavailable','desktop_auth_required','desktop_worker_unavailable'].includes(failure?.code)) fail(failure.code);
      fail('desktop_local_target_unavailable');
    }
    // Multiple authenticated instances registering the SAME physical desktop
    // are alternate transports, not different computers. Keep the known route.
    candidates.sort((a,b) => Number(b.connection.id === pinned?.connection_id) - Number(a.connection.id === pinned?.connection_id)
      || a.connection.id.localeCompare(b.connection.id) || a.target.capability_id.localeCompare(b.target.capability_id));
    return commit(candidates[0]);
  }
  async resolve(operation, { revalidate = false } = {}) {
    // The saved binding is cached: never force a full multi-connection rescan
    // for every frame. Targets requests re-verify the pinned Windows session
    // identity with a bounded, single-connection check; stale bindings are
    // refreshed lazily and never silently substituted.
    let ready = await this.prepare();
    const current = this.registry.get(ready.connection.id);
    if (!current?.enabled || current.remote_url !== ready.connection.remote_url) {
      this.ready=null; fail('desktop_connection_changed');
    }
    if (operation === 'targets') {
      ready = await this.refreshTargetBinding(ready,{ force:revalidate }) || ready;
    }
    return ready;
  }
  async refreshTargetBinding(ready, { force = false } = {}) {
    if (this.refreshPromise) return this.refreshPromise;
    const promise = (async () => {
      if (!ready || !this.config?.enabled) return ready;
      const pinned=this.config.binding;
      // Cheap memory-only session check first: no OS process spawn and no
      // upstream work. The verification interval is consulted BEFORE any
      // OS identity query so repeated targets requests stay bounded.
      const cachedLocal=this.hostIdentity();
      const cachedSessionChanged = !pinned
        || (cachedLocal.physical_host_id && pinned.physical_host_id !== cachedLocal.physical_host_id)
        || (cachedLocal.interactive_session_id && pinned.interactive_session_id !== cachedLocal.interactive_session_id);
      if (!cachedSessionChanged && !force && this.bindingVerifiedAt
          && Date.now() - this.bindingVerifiedAt < BINDING_VERIFY_INTERVAL_MS) {
        return ready; // bounded: no per-request OS queries or upstream rescans
      }
      // Bounded, asynchronous OS identity verification. A failed query falls
      // back to the last known identity; the verification timestamp still
      // advances so a failing query cannot spin into a tight retry loop.
      const local=await this.hostIdentityAsync({ refreshSession:true, force });
      const sessionChanged = !pinned
        || (local.physical_host_id && pinned.physical_host_id !== local.physical_host_id)
        || (local.interactive_session_id && pinned.interactive_session_id !== local.interactive_session_id);
      if (!sessionChanged) {
        this.bindingVerifiedAt=Date.now();
        const verified=await this.verifyBoundTargets(ready.connection.id);
        if (verified === null) return ready; // transient verification failure: keep the cached binding
        const match=verified.find(target => sameSessionIdentity(target, ready.target));
        if (match) {
          if (sameTargetValue(match, ready.target)) return ready;
          // Same Windows session with a refreshed worker generation or
          // capability: update the cached binding in place. The session
          // identity itself never changes on this path.
          return this.commitTarget(ready, match);
        }
        if (verified.some(target => target.device_id !== undefined && target.device_id === ready.target.device_id)) {
          // Another Windows user session now reports for the same device.
          // Serving it would silently switch users: fail and let the client
          // rediscovery bind only the CURRENT local interactive session.
          this.ready=null;
          fail('desktop_target_changed');
        }
        // The bound target vanished: fall through to bounded rediscovery.
      }
      this.ready=null;
      return await this.prepare({ force:true });
    })();
    this.refreshPromise=promise;
    try { return await promise; }
    finally { if (this.refreshPromise === promise) this.refreshPromise=null; }
  }
  async verifyBoundTargets(connectionId) {
    try {
      const response=await this.gateway.request('/api/v1/desktop/operation',{ method:'POST',
        headers:{ 'Content-Type':'application/json' }, signal:AbortSignal.timeout(4500),
        body:JSON.stringify({ operation:'targets',client_id:'workbench-desktop-installation' }) },connectionId);
      const result=await response.json();
      return response.ok && result.ok === true ? (result.targets || []) : null;
    } catch { return null; }
  }
  commitTarget(ready, target) {
    const instanceId=String(target.instance_id || this.config.binding?.instance_id || '').toLowerCase();
    const next={ ...this.config, binding:{
      physical_host_id: target.physical_host_id ?? this.config.binding?.physical_host_id,
      interactive_session_id: target.interactive_session_id ?? this.config.binding?.interactive_session_id,
      connection_id: ready.connection.id,
      remote_url: ready.connection.remote_url,
      instance_id: instanceId,
    } };
    this.save(next);
    this.config=next;
    const updated={ ...ready, target, instanceId };
    this.ready=updated;
    return updated;
  }
  status() { return { enabled:this.config?.enabled === true,ready:Boolean(this.ready),preparing:Boolean(this.pending),
    error_code:this.error || '', error_detail:this.errorDetail || '', bound_instance:this.ready?.instanceId || '', binding:this.config?.binding || null,
    revision:this.config?.revision ?? 0, user_selected:this.config?.user_selected === true }; }
}

/** @deprecated Use RemoteDesktopInstallation. */
export const DesktopInstallation = RemoteDesktopInstallation;
