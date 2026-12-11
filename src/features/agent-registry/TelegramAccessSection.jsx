import { useEffect, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { normalizeTelegramUserId, parseTelegramAccessSnapshot } from '../../../shared/telegram_access_contract.js';

const TEXT = {
  en: {
    title:'Telegram users', global:'All Agents', agent:'This Agent',
    globalHelp:'These users can access every Agent through Telegram.',
    globalUnavailable:'Global user changes are unavailable until the affected Agents are ready.',
    agentHelp:'New Agent-only users can chat but cannot use management commands; existing users may retain previous permissions.',
    startHelp:'Each user must open the bot in Telegram and press Start before chatting.',
    input:'Telegram user ID', add:'Add user', remove:'Remove', removeGlobal:'Remove global user',
    removeAgent:'Remove Agent user', removeQuestion:'Remove access for {id}?',
    globalRemoveHelp:'Agent-specific access may still remain.',
    agentRemoveHelp:'Global access may still remain.',
    confirm:'Confirm removal', cancel:'Cancel', primary:'Primary user',
    invalid:'Enter a valid numeric Telegram user ID.', duplicate:'This user is already listed.',
    changed:'Access settings changed. Reload before trying again.',
    uncertain:'The result could not be confirmed. Reload before trying again.', reload:'Reload',
    loading:'Loading Telegram users…', unavailable:'Telegram user management is unavailable for this Agent. Check the connection and try again.',
    loadFailed:'Could not load Telegram users. Check the connection and try again.', retry:'Retry',
  },
  ja: {
    title:'Telegram ユーザー', global:'すべてのエージェント', agent:'このエージェント',
    globalHelp:'これらのユーザーは Telegram からすべてのエージェントにアクセスできます。',
    agentHelp:'このエージェントのみに追加された新しいユーザーはチャットできますが、管理コマンドは使えません。既存ユーザーには以前の権限が残る場合があります。',
    globalUnavailable:'対象のエージェントが利用可能になるまで、全体ユーザーを変更できません。',
    startHelp:'会話を始める前に、各ユーザーが Telegram でボットを開き、開始を押してください。',
    input:'Telegram ユーザー ID', add:'ユーザーを追加', remove:'削除', removeGlobal:'全体ユーザーを削除',
    removeAgent:'エージェントユーザーを削除', removeQuestion:'{id} のアクセスを削除しますか？',
    globalRemoveHelp:'エージェントごとのアクセス権は残る場合があります。',
    agentRemoveHelp:'全体のアクセス権は残る場合があります。',
    confirm:'削除を確認', cancel:'キャンセル', primary:'メインユーザー',
    invalid:'有効な数値の Telegram ユーザー ID を入力してください。', duplicate:'このユーザーは既に登録されています。',
    changed:'アクセス設定が変更されました。再読み込みしてください。',
    uncertain:'結果を確認できませんでした。再読み込みしてください。', reload:'再読み込み',
    loading:'Telegram ユーザーを読み込み中…', unavailable:'このエージェントの Telegram ユーザー管理は利用できません。接続を確認して再試行してください。',
    loadFailed:'Telegram ユーザーを読み込めませんでした。接続を確認して再試行してください。', retry:'再試行',
  },
  'zh-CN': {
    title:'Telegram 用户', global:'所有智能体', agent:'当前智能体',
    globalHelp:'这些用户可以通过 Telegram 访问所有智能体。',
    agentHelp:'新添加的仅限当前智能体的用户可以聊天，但不能使用管理命令；已有用户可能保留原有权限。',
    startHelp:'每位用户需先在 Telegram 中打开机器人并点击开始，才能聊天。',
    globalUnavailable:'相关智能体准备就绪前，暂时无法修改全局用户。',
    input:'Telegram 用户 ID', add:'添加用户', remove:'移除', removeGlobal:'移除全局用户',
    removeAgent:'移除智能体用户', removeQuestion:'移除 {id} 的访问权限？',
    globalRemoveHelp:'该用户可能仍通过智能体专属授权访问。',
    agentRemoveHelp:'该用户可能仍通过全局授权访问。',
    confirm:'确认移除', cancel:'取消', primary:'主要用户',
    invalid:'请输入有效的数字 Telegram 用户 ID。', duplicate:'该用户已在列表中。',
    changed:'访问设置已更改，请重新加载后再操作。',
    uncertain:'无法确认操作结果，请重新加载后再操作。', reload:'重新加载',
    loading:'正在加载 Telegram 用户…', unavailable:'当前智能体的 Telegram 用户管理暂不可用，请检查连接后重试。',
    loadFailed:'无法加载 Telegram 用户，请检查连接后重试。', retry:'重试',
  },
  'zh-TW': {
    title:'Telegram 使用者', global:'所有智慧體', agent:'目前智慧體',
    globalHelp:'這些使用者可以透過 Telegram 存取所有智慧體。',
    agentHelp:'新加入的僅限目前智慧體的使用者可以聊天，但不能使用管理指令；既有使用者可能保留原有權限。',
    startHelp:'每位使用者需先在 Telegram 中開啟機器人並點選開始，才能聊天。',
    input:'Telegram 使用者 ID', add:'新增使用者', remove:'移除', removeGlobal:'移除全域使用者',
    globalUnavailable:'相關智慧體準備就緒前，暫時無法修改全域使用者。',
    removeAgent:'移除智慧體使用者', removeQuestion:'移除 {id} 的存取權限？',
    globalRemoveHelp:'該使用者可能仍透過智慧體專屬授權存取。',
    agentRemoveHelp:'該使用者可能仍透過全域授權存取。',
    confirm:'確認移除', cancel:'取消', primary:'主要使用者',
    invalid:'請輸入有效的數字 Telegram 使用者 ID。', duplicate:'此使用者已在清單中。',
    changed:'存取設定已變更，請重新載入後再操作。',
    uncertain:'無法確認操作結果，請重新載入後再操作。', reload:'重新載入',
    loading:'正在載入 Telegram 使用者…', unavailable:'目前智慧體的 Telegram 使用者管理暫時無法使用，請檢查連線後重試。',
    loadFailed:'無法載入 Telegram 使用者，請檢查連線後重試。', retry:'重試',
  },
};

export default function TelegramAccessSection({agentId, connectionId, connectionScope, language='en', readOnly=false, onOwnerConfigured}) {
  const text = TEXT[language] || TEXT.en;
  const fence = JSON.stringify([agentId || '', connectionId || '', connectionScope || '']);
  const tokenRef = useRef(null);
  if (tokenRef.current?.fence !== fence) tokenRef.current = {fence,active:true};
  const token = tokenRef.current;
  const isCurrent = captured => captured.active && tokenRef.current === captured;
  const busyRef = useRef(false);
  const loadSerial = useRef(0);
  const [view,setView] = useState(null);
  const [input,setInput] = useState({global:'',agent:''});
  const [error,setError] = useState('');
  const [locked,setLocked] = useState(false);
  const [busy,setBusy] = useState(false);
  const [confirmation,setConfirmation] = useState(null);
  const headers = {
    'Content-Type':'application/json',
    'X-Workbench-Connection-Id':String(connectionId || '').trim(),
    'X-Workbench-Connection-Scope':connectionScope ? fingerprintText(String(connectionScope).trim()) : '',
  };
  const root = `/api/agents/${encodeURIComponent(agentId || '')}/telegram-access`;

  async function load(captured) {
    const serial = ++loadSerial.current;
    if (!isCurrent(captured)) return;
    setView({fence:captured.fence,status:'loading'});
    if (!agentId || !connectionId || !connectionScope) {
      setView({fence:captured.fence,status:'loadFailed'});
      return;
    }
    try {
      const response = await fetch(root,{method:'GET',headers,cache:'no-store'});
      const payload = await response.json().catch(()=>null);
      if (!isCurrent(captured) || serial !== loadSerial.current) return;
      const snapshot = response.ok ? parseTelegramAccessSnapshot(payload,agentId) : null;
      const status = response.status === 404 || response.status === 501
        || payload?.error_code === 'telegram_access_unavailable' ? 'unavailable' : 'loadFailed';
      setView(snapshot ? {fence:captured.fence,snapshot} : {fence:captured.fence,status});
      setLocked(false); setError('');
    } catch {
      if (isCurrent(captured) && serial === loadSerial.current) {
        setView({fence:captured.fence,status:'loadFailed'}); setLocked(false); setError('');
      }
    }
  }

  useEffect(() => {
    token.active=true; busyRef.current=false;
    setView(null); setInput({global:'',agent:''}); setError('');
    setLocked(false); setBusy(false); setConfirmation(null);
    void load(token);
    return () => {token.active=false;};
  },[token]);

  const snapshot = view?.fence === fence ? view.snapshot : null;
  async function change(scope,action,rawId) {
    if (!snapshot || !isCurrent(token) || busyRef.current || locked || readOnly
        || (scope==='global' && !snapshot.globalManagementSupported)) return;
    const id = normalizeTelegramUserId(rawId);
    if (!id) {setError('invalid'); return;}
    if (action==='add' && snapshot[scope].includes(id)) {setError('duplicate'); return;}
    if (action==='remove' && (!snapshot[scope].includes(id)
        || (scope==='global' && snapshot.primary===id))) return;
    busyRef.current=true; setBusy(true); setError('');
    try {
      const response = await fetch(root,{
        method:'PUT', headers, cache:'no-store',
        body:JSON.stringify({expected_revision:snapshot.revision,scope,action,user_id:id}),
      });
      const payload = await response.json().catch(()=>null);
      if (!isCurrent(token)) return;
      const updated = response.ok ? parseTelegramAccessSnapshot(payload,agentId) : null;
      if (updated) {
        setView({fence:token.fence,snapshot:updated});
        setInput(current=>({...current,[scope]:''}));
        setConfirmation(null);
        if (!snapshot.primary && updated.primary) onOwnerConfigured?.();
      } else {
        setError(response.status===409 ? 'changed'
          : response.status===501 ? (scope==='global' ? 'globalUnavailable' : 'unavailable')
            : 'uncertain');
        setLocked(true); setConfirmation(null);
      }
    } catch {
      if (isCurrent(token)) {setError('uncertain');setLocked(true);setConfirmation(null);}
    } finally {
      if (isCurrent(token)) {busyRef.current=false;setBusy(false);}
    }
  }

  if (!snapshot) {
    const status = view?.fence === fence ? view.status : 'loading';
    return (
      <fieldset className="agent-telegram-mirror" data-telegram-access>
        <legend>{text.title}</legend>
        {status === 'loading' ? <p role="status">{text.loading}</p> : <>
          <p className="agent-telegram-error" role="alert">{text[status] || text.loadFailed}</p>
          <button type="button" data-ui-variant="secondary"
            disabled={!agentId || !connectionId || !connectionScope}
            onClick={()=>void load(token)}>{text.retry}</button>
        </>}
      </fieldset>
    );
  }
  const disabled=readOnly || busy || locked;
  return (
    <fieldset className="agent-telegram-mirror" data-telegram-access>
      <legend>{text.title}</legend>
      <p className="agent-telegram-mirror-help">{text.startHelp}</p>
      {['global','agent'].map(scope => (
        <section key={scope} className="agent-telegram-access-group">
          <strong>{text[scope]}</strong>
          <p className="agent-telegram-mirror-help">{text[`${scope}Help`]}</p>
          {scope==='global' && !snapshot.globalManagementSupported ? <>
            <p className="agent-telegram-error" role="status">{text.globalUnavailable}</p>
            <button type="button" data-ui-variant="secondary" disabled={busy}
              onClick={()=>void load(token)}>{text.retry}</button>
          </> : null}
          <ul className="agent-telegram-access-list">
            {snapshot[scope].map(id => (
              <li key={id}>
                <span id={`telegram-access-entry-${scope}-${id}`}>{id}{scope==='global' && id===snapshot.primary ? ` · ${text.primary}` : ''}</span>
                {scope==='global' && id===snapshot.primary ? null :
                  <button type="button" data-ui-variant="quiet"
                    disabled={disabled || (scope==='global' && !snapshot.globalManagementSupported)}
                    aria-label={scope==='global' ? text.removeGlobal : text.removeAgent}
                    aria-describedby={`telegram-access-entry-${scope}-${id}`}
                    onClick={()=>setConfirmation({scope,id})}>{text.remove}</button>}
              </li>
            ))}
          </ul>
          <div className="agent-telegram-mirror-control">
            <label className="agent-telegram-field">
              <span>{text.input}</span>
              <input data-telegram-id={scope} type="text" inputMode="numeric" autoComplete="off"
                value={input[scope]} disabled={disabled || (scope==='global' && !snapshot.globalManagementSupported)}
                onChange={event=>{setInput(current=>({...current,[scope]:event.target.value}));if(!locked)setError('');}}
                onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void change(scope,'add',input[scope]);}}} />
            </label>
            <button type="button" data-ui-variant="secondary" data-add-telegram={scope}
              disabled={disabled || (scope==='global' && !snapshot.globalManagementSupported)}
              onClick={()=>void change(scope,'add',input[scope])}>{text.add}</button>
          </div>
        </section>
      ))}
      {confirmation ? <div role="group" aria-labelledby="telegram-access-confirm-label">
        <p id="telegram-access-confirm-label">{text.removeQuestion.replace('{id}',confirmation.id)}</p>
        <p className="agent-telegram-mirror-help">{text[`${confirmation.scope}RemoveHelp`]}</p>
        <button type="button" data-ui-variant="secondary" disabled={disabled}
          onClick={()=>setConfirmation(null)}>{text.cancel}</button>
        <button type="button" data-ui-variant="danger" disabled={disabled}
          onClick={()=>void change(confirmation.scope,'remove',confirmation.id)}>{text.confirm}</button>
      </div> : null}
      {error ? <p className="agent-telegram-error" role="alert">{text[error]}</p> : null}
      {locked ? <button type="button" data-ui-variant="secondary" disabled={busy}
        onClick={()=>void load(token)}>{error==='unavailable' || error==='globalUnavailable' ? text.retry : text.reload}</button> : null}
    </fieldset>
  );
}
