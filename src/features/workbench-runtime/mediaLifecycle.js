let currentPolicy=null;
let observers=0;
const policyListeners=new Set();
export function desktopResumeRequired(environment=globalThis){
  return Boolean(environment.hashiMediaLifecycle && (!currentPolicy || currentPolicy.blocked ||
    currentPolicy.resume_required || currentPolicy.quitting));
}
export async function resumeDesktopMedia(environment=globalThis){
  const bridge=environment.hashiMediaLifecycle;
  if(!bridge)return true;
  try{const result=await bridge.resume();if(result?.policy?.version!==1)return false;
    currentPolicy=result.policy;await Promise.allSettled([...policyListeners].map(accept=>accept(currentPolicy)));
    return !currentPolicy.blocked&&!currentPolicy.resume_required&&!currentPolicy.quitting;
  }catch{return false;}
}
/** Fixed preload capability; ordinary browsers retain their visibility behaviour. */
export function observeMediaLifecycle({environment=globalThis,onBackground=()=>{},onForeground=()=>{},
  onSuspend=onBackground,onQuit=()=>{}}={}){
  let stopped=false,lastMode='',transition=Promise.resolve();
  const document=environment.document,bridge=environment.hashiMediaLifecycle;
  let policy=null;
  if(bridge)observers++;
  const update=()=>{
    if(stopped || (bridge && !policy))return transition;
    const mode=policy?.quitting?'quit':policy?.desktop
      ?(policy.blocked||policy.resume_required?'suspended':'foreground')
      :document?.visibilityState==='hidden'?'background':'foreground';
    if(mode===lastMode)return transition;lastMode=mode;
    let result;
    if(mode==='quit')result=Promise.resolve(onQuit()).finally(()=>bridge?.quiesced?.().catch(()=>{}));
    else if(mode==='suspended')result=onSuspend(policy.reason||'desktop_suspended');
    else if(mode==='background')result=onBackground('visibility_hidden');
    else result=onForeground(policy?.desktop?'desktop_visible_or_hidden':'visibility_visible');
    transition=Promise.resolve(result).catch(()=>false);return transition;
  };
  const accept=value=>{
    const p=value?.policy||value;
    if(p?.version!==1||p.desktop!==true||typeof p.blocked!=='boolean'||typeof p.resume_required!=='boolean')return;
    if(policy&&Number(p.revision)<Number(policy.revision))return;
    policy=p;currentPolicy=p;return update();
  };
  let off=()=>{};
  if(bridge){
    policyListeners.add(accept);
    off=bridge.onState(accept);
    void Promise.resolve(bridge.getState()).then(accept).catch(()=>{policy=null;update();});
  }
  document?.addEventListener?.('visibilitychange',update);
  update();
  return()=>{stopped=true;off?.();document?.removeEventListener?.('visibilitychange',update);
    policyListeners.delete(accept);if(bridge&&--observers===0)currentPolicy=null;};
}
