/** Fixed media setup operations; credentials never enter logs or responses. */
import express from 'express';
import {boundedCallJson} from './call_proxy.js';
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const EXTRA={status:[],test:['expected_revision'],save_key:['expected_revision','service_id','api_key'],
  save_binding:['expected_revision','binding']};
const fail=(code,status=400)=>{throw Object.assign(Error(code),{code,status});};
export function prepareMediaServiceOperation(body){
  if(!body || !Object.hasOwn(EXTRA,body.operation) || !['phone','call','translate'].includes(body.entrypoint))fail('setup_operation_invalid');
  const common=['connection_id','connection_key','operation','entrypoint','agent_id','session_id','context_generation'];
  if(Object.keys(body).some(k=>![...common,...EXTRA[body.operation]].includes(k)))fail('setup_body_invalid');
  for(const key of ['connection_id','agent_id','session_id'])if(!ID.test(body[key] || '') || typeof body[key]!=='string')fail('setup_scope_invalid');
  if(!Number.isSafeInteger(body.context_generation) || body.context_generation<1)fail('setup_scope_invalid');
  if(body.operation!=='status' && !/^[a-f0-9]{64}$/.test(body.expected_revision || ''))fail('setup_configuration_changed',409);
  if(body.operation==='save_key' && (!ID.test(body.service_id || '') || typeof body.api_key!=='string'
    || !body.api_key.trim() || body.api_key.length>4096))fail('setup_key_invalid');
  if(body.operation==='save_binding'){
    if(body.entrypoint!=='translate' || !body.binding || typeof body.binding!=='object' || Array.isArray(body.binding))fail('setup_binding_invalid');
    const keys=['node_id','service_id','base_url','location','authenticated'];
    if(keys.some(k=>!Object.hasOwn(body.binding,k)) || Object.keys(body.binding).some(k=>![...keys,'manifest_path'].includes(k)))fail('setup_binding_invalid');
    if(body.binding.manifest_path!==undefined && (typeof body.binding.manifest_path!=='string' || body.binding.manifest_path.length>1024))fail('setup_binding_invalid');
    if(!ID.test(body.binding.node_id || '') || !ID.test(body.binding.service_id || '') || typeof body.binding.base_url!=='string'
      || body.binding.base_url.length>2048 || !['local','lan'].includes(body.binding.location) || typeof body.binding.authenticated!=='boolean')fail('setup_binding_invalid');
  }
  return Object.fromEntries(Object.entries(body).filter(([key])=>!['connection_id','connection_key'].includes(key)));
}
function publicResult(value){
  const pick=(row,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(row || {},key)).map(key=>[key,row[key]]));
  return {...pick(value,['ok','entrypoint','revision','configured','reason']),
    ...(Array.isArray(value.services)?{services:value.services.map(s=>pick(s,['id','label','kind','model','endpoint','credential_editable','credential_configured']))}:{}),
    ...(value.binding?{binding:pick(value.binding,['node_id','service_id','base_url','location','authenticated','manifest_path'])}:{}),
    ...(Array.isArray(value.results)?{results:value.results.map(r=>pick(r,['id','label','scope','ok','error_code']))}:{})};
}
export function createMediaServiceProxy({registry,gateway,connectionKeyFor}){
  return async(req,res)=>{
    const reply=(status,value)=>res.status(status).set('Cache-Control','no-store, private').json(value);
    let operation;
    try{
      if(req.headers['sec-fetch-site']==='cross-site' || !(req.headers['content-type'] || '').startsWith('application/json'))fail('setup_provenance_rejected',403);
      const payload=prepareMediaServiceOperation(req.body);operation=payload.operation;
      const connection=registry.get(req.body.connection_id);
      if(!connection?.enabled)fail('setup_connection_unavailable',503);
      const key=connectionKeyFor(connection,gateway.fromInstance);
      if(operation!=='status' && req.body.connection_key!==key)fail('setup_configuration_changed',409);
      const response=await gateway.request('/api/v1/media-services/operation',{
        method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(payload),
      },connection.id);
      const value=await boundedCallJson(response);
      if(!response.ok || value.ok!==true){
        const connectionAuth=response.status===401 || (response.status===403 && value.error_code!=='setup_permission_denied');
        const code=connectionAuth?'setup_connection_auth_required':/^[a-z][a-z0-9_]{1,100}$/.test(value.error_code || '')?value.error_code:'setup_upstream_failed';
        return reply(response.status>=400?response.status:502,{ok:false,error_code:code});
      }
      return reply(200,{...publicResult(value),connection_key:key});
    }catch(error){
      const code=/^setup_[a-z0-9_]{1,100}$/.test(error.code || '')?error.code:
        operation?.startsWith('save_')?'setup_outcome_unknown':'setup_service_unreachable';
      return reply(error.status || 502,{ok:false,error_code:code});
    }
  };
}
export function registerMediaServiceRoutes(app,options){
  app.post('/api/media-services/operation',express.json({limit:'16kb'}),createMediaServiceProxy(options),
    (error,_req,res,next)=>{
      if(!['entity.too.large','entity.parse.failed'].includes(error?.type))return next(error);
      return res.status(error.type==='entity.too.large'?413:400).set('Cache-Control','no-store').json({ok:false,error_code:'setup_body_invalid'});
    });
}
