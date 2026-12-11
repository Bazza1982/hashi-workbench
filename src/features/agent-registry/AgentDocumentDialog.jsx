import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { classifyDocumentWrite, documentFailureMessage } from '../../../shared/agent_document_failure_contract.js';

const TEXT = {
  en: {
    title: 'Edit Agent.md', intro: 'Open or download the file and edit it in your preferred app. When finished, select the edited file below to save it back to this Agent.',
    open: 'Open in an app / download', choose: 'Choose edited file', save: 'Save changes', close: 'Close', reload: 'Reload current',
    loading: 'Loading…', selected: 'Selected:', saving: 'Saving…', saved: 'Saved. Future requests use the updated document.',
    unavailable: 'Could not open this Agent document. Check the connection and try again.',
    invalid: 'The selected file is not a valid Agent document, or is too large.',
    conflict: 'The document changed while you were editing. Your file was not saved over it; reopen and review the current document.',
    overwrite: 'Overwrite latest after review',
    uncertain: 'The save could not be confirmed. Reopen the document and check its contents before trying again.',
    refused: 'The instance refused this save.',
    notStarted: 'The save did not reach the instance, so the document is unchanged.',
    reasons: {
      connection_changed: 'the selected connection changed', hashi_connection_changed: 'the selected connection changed',
      pcm_unavailable: 'the instance could not serve the Agent document',
      pcm_unreadable: 'the instance could not read the Agent document',
      pcm_missing: 'the Agent document is missing on the instance',
      pcm_symlink_forbidden: 'the Agent document is not a regular file',
      pcm_too_large: 'the Agent document is too large',
      agent_not_found: 'the instance has no such Agent',
      not_authenticated: 'the instance did not accept the Workbench credential',
      management_required: 'this account may not manage the Agent',
      auth_required: 'the instance requires authentication',
      auth_failed: 'the instance rejected the connection credential',
      remote_authentication: 'the instance rejected the connection credential',
      local_workbench_unavailable: 'the instance Workbench is not running',
      hashi_connection_unavailable: 'Workbench is not connected to an instance',
      hashi_gateway_timeout: 'the instance did not answer in time',
      hashi_shared_token_missing: 'Workbench has no shared token for this instance',
      hashi_connection_not_found: 'that connection no longer exists',
      hashi_connection_disabled: 'that connection is disabled',
      hashi_api_path_invalid: 'Workbench asked for an invalid instance path',
      hashi_instance_identity_unavailable: 'the instance identity could not be verified',
      upstream_body_timeout: 'the instance did not finish answering in time',
      upstream_body_too_large: 'the instance answered with more than Workbench can read',
      invalid_target: 'the Agent name is not valid',
      invalid_action: 'the request was not valid',
      outcome_unknown: 'the instance did not confirm the result',
    },
  },
  ja: {
    title: 'Agent.md を編集', intro: 'ファイルを開くかダウンロードして、お好きなアプリで編集します。編集後、下でファイルを選択してこのエージェントに保存してください。',
    open: 'アプリで開く / ダウンロード', choose: '編集済みファイルを選択', save: '変更を保存', close: '閉じる', reload: '再読み込み',
    loading: '読み込み中…', selected: '選択中:', saving: '保存中…', saved: '保存しました。以後のリクエストに反映されます。',
    unavailable: 'エージェントの文書を開けませんでした。接続を確認してください。',
    invalid: 'ファイルが有効なエージェント文書ではないか、サイズが大きすぎます。',
    conflict: '編集中に文書が変更されたため上書きしませんでした。現在の文書を再度開いて確認してください。',
    overwrite: '確認後、最新を上書き',
    uncertain: '保存を確認できませんでした。再試行前に文書を開いて確認してください。',
    refused: 'インスタンスがこの保存を拒否しました。',
    notStarted: '保存はインスタンスに届いておらず、文書は変更されていません。',
    reasons: {
      connection_changed: '選択中の接続が変わりました', hashi_connection_changed: '選択中の接続が変わりました',
      pcm_unavailable: 'インスタンスが文書を返せませんでした',
      pcm_unreadable: 'インスタンスが文書を読めませんでした',
      pcm_missing: 'インスタンスに文書がありません',
      pcm_symlink_forbidden: '文書が通常のファイルではありません',
      pcm_too_large: '文書が大きすぎます',
      agent_not_found: 'インスタンスにそのエージェントがありません',
      not_authenticated: 'インスタンスが Workbench の資格情報を受け付けませんでした',
      management_required: 'このアカウントには管理権限がありません',
      auth_required: 'インスタンスが認証を要求しています',
      auth_failed: 'インスタンスが接続資格情報を拒否しました',
      remote_authentication: 'インスタンスが接続資格情報を拒否しました',
      local_workbench_unavailable: 'インスタンスの Workbench が動作していません',
      hashi_connection_unavailable: 'Workbench がインスタンスに接続されていません',
      hashi_gateway_timeout: 'インスタンスが時間内に応答しませんでした',
      hashi_shared_token_missing: 'このインスタンスの共有トークンが設定されていません',
      hashi_connection_not_found: 'その接続は存在しません',
      hashi_connection_disabled: 'その接続は無効です',
      hashi_api_path_invalid: 'インスタンスへの要求パスが不正です',
      hashi_instance_identity_unavailable: 'インスタンスの同一性を確認できませんでした',
      upstream_body_timeout: 'インスタンスの応答が時間内に完了しませんでした',
      upstream_body_too_large: 'インスタンスの応答が大きすぎます',
      invalid_target: 'エージェント名が正しくありません',
      invalid_action: 'リクエストが正しくありません',
      outcome_unknown: 'インスタンスが結果を確認できませんでした',
    },
  },
  'zh-CN': {
    title: '编辑 Agent.md', intro: '打开或下载文件，在您选择的应用中编辑。编辑完成后，在下方选择修改后的文件，保存回这个智能体。',
    open: '用应用打开 / 下载', choose: '选择编辑后的文件', save: '保存修改', close: '关闭', reload: '重新加载',
    loading: '正在加载…', selected: '已选择：', saving: '正在保存…', saved: '已保存，后续请求会使用更新后的文档。',
    unavailable: '无法打开该智能体的文档，请检查连接后重试。',
    invalid: '选择的文件不是有效的智能体文档，或文件过大。',
    conflict: '编辑期间文档已变化，您的文件没有覆盖原文档。请重新打开并核对当前内容。',
    overwrite: '核对后覆盖最新版本',
    uncertain: '保存结果未能确认，请重新打开文档核对内容后再操作。',
    refused: '该实例拒绝了这次保存。',
    notStarted: '这次保存没有送到该实例，文档没有被修改。',
    reasons: {
      connection_changed: '当前选中的连接已变化', hashi_connection_changed: '当前选中的连接已变化',
      pcm_unavailable: '该实例没能提供文档',
      pcm_unreadable: '该实例读不到文档',
      pcm_missing: '该实例上没有这份文档',
      pcm_symlink_forbidden: '文档不是普通文件',
      pcm_too_large: '文档过大',
      agent_not_found: '该实例上没有这个智能体',
      not_authenticated: '该实例没有接受 Workbench 的凭据',
      management_required: '当前账户没有管理该智能体的权限',
      auth_required: '该实例要求身份验证',
      auth_failed: '该实例拒绝了连接凭据',
      remote_authentication: '该实例拒绝了连接凭据',
      local_workbench_unavailable: '该实例的 Workbench 没有运行',
      hashi_connection_unavailable: 'Workbench 没有连接到任何实例',
      hashi_gateway_timeout: '该实例没有及时响应',
      hashi_shared_token_missing: 'Workbench 没有配置该实例的共享令牌',
      hashi_connection_not_found: '该连接已不存在',
      hashi_connection_disabled: '该连接已停用',
      hashi_api_path_invalid: 'Workbench 请求了无效的实例路径',
      hashi_instance_identity_unavailable: '无法核实该实例的身份',
      upstream_body_timeout: '该实例的响应没有按时传完',
      upstream_body_too_large: '该实例的响应超出 Workbench 的读取上限',
      invalid_target: '智能体名称无效',
      invalid_action: '请求无效',
      outcome_unknown: '该实例没有确认结果',
    },
  },
  'zh-TW': {
    title: '編輯 Agent.md', intro: '開啟或下載檔案，在您選擇的應用程式中編輯。完成後，在下方選擇修改後的檔案，儲存回這個智慧體。',
    open: '用應用程式開啟 / 下載', choose: '選擇編輯後的檔案', save: '儲存修改', close: '關閉', reload: '重新載入',
    loading: '正在載入…', selected: '已選擇：', saving: '正在儲存…', saved: '已儲存，後續請求會使用更新後的文件。',
    unavailable: '無法開啟此智慧體的文件，請檢查連線後重試。',
    invalid: '選擇的檔案不是有效的智慧體文件，或檔案過大。',
    conflict: '編輯期間文件已變更，您的檔案沒有覆蓋原文件。請重新開啟並核對目前內容。',
    overwrite: '核對後覆蓋最新版本',
    uncertain: '儲存結果未能確認，請重新開啟文件核對內容後再操作。',
    refused: '該實例拒絕了這次儲存。',
    notStarted: '這次儲存沒有送到該實例，文件沒有被修改。',
    reasons: {
      connection_changed: '目前選取的連線已變更', hashi_connection_changed: '目前選取的連線已變更',
      pcm_unavailable: '該實例沒能提供文件',
      pcm_unreadable: '該實例讀不到文件',
      pcm_missing: '該實例上沒有這份文件',
      pcm_symlink_forbidden: '文件不是一般檔案',
      pcm_too_large: '文件過大',
      agent_not_found: '該實例上沒有這個智慧體',
      not_authenticated: '該實例沒有接受 Workbench 的憑證',
      management_required: '目前帳戶沒有管理該智慧體的權限',
      auth_required: '該實例要求身分驗證',
      auth_failed: '該實例拒絕了連線憑證',
      remote_authentication: '該實例拒絕了連線憑證',
      local_workbench_unavailable: '該實例的 Workbench 沒有執行',
      hashi_connection_unavailable: 'Workbench 沒有連線到任何實例',
      hashi_gateway_timeout: '該實例沒有及時回應',
      hashi_shared_token_missing: 'Workbench 沒有設定該實例的共用權杖',
      hashi_connection_not_found: '該連線已不存在',
      hashi_connection_disabled: '該連線已停用',
      hashi_api_path_invalid: 'Workbench 請求了無效的實例路徑',
      hashi_instance_identity_unavailable: '無法核實該實例的身分',
      upstream_body_timeout: '該實例的回應沒有按時傳完',
      upstream_body_too_large: '該實例的回應超出 Workbench 的讀取上限',
      invalid_target: '智慧體名稱無效',
      invalid_action: '請求無效',
      outcome_unknown: '該實例沒有確認結果',
    },
  },
};

export function agentDocumentLabel(language) { return (TEXT[language] || TEXT.en).title; }

export default function AgentDocumentDialog({ agentId, connectionId, connectionScope, language, onClose }) {
  const text = TEXT[language] || TEXT.en;
  const [snapshot, setSnapshot] = useState(null);
  const [file, setFile] = useState(null);
  const [editedRevision, setEditedRevision] = useState(null);
  const [conflict, setConflict] = useState(false);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const reloadControllerRef = useRef(null);
  const operationSeqRef = useRef(0);
  const headers = {
    'X-Workbench-Connection-Id': connectionId,
    'X-Workbench-Connection-Scope': fingerprintText(String(connectionScope || '').trim()),
  };
  const root = `/api/agents/${encodeURIComponent(agentId)}/agent-document`;

  // A failure must name the instance, the Agent and the reason: "check the
  // connection" alone leaves a remote-instance user with nothing to act on.
  const describeFailure = (code, status, prefix = text.unavailable) => documentFailureMessage({
    code, status, instanceId: connectionId, agentId,
    unavailable: prefix, reasonText: text.reasons?.[code] || '',
  });

  const loadSnapshot = async ({ silent = false } = {}) => {
    if (!mountedRef.current) return;
    reloadControllerRef.current?.abort();
    const controller = new AbortController();
    reloadControllerRef.current = controller;
    const seq = ++operationSeqRef.current;
    if (!silent) { setStatus('loading'); setError(''); setConflict(false); }
    try {
      const response = await fetch(root, { headers, cache: 'no-store', signal: controller.signal });
      let result = null;
      try { result = await response.json(); } catch { result = null; }
      if (!response.ok || result?.ok !== true || typeof result.content !== 'string'
          || !/^[a-f0-9]{64}$/u.test(result.revision)) {
        const failure = new Error('agent_document_unavailable');
        failure.code = String(result?.error_code || '');
        failure.status = response.status;
        throw failure;
      }
      if (mountedRef.current && seq === operationSeqRef.current && !controller.signal.aborted) {
        setSnapshot(result);
        setStatus('ready');
        if (!silent) setError('');
      }
    } catch (failure) {
      if (mountedRef.current && seq === operationSeqRef.current && !controller.signal.aborted && !silent) {
        setStatus('error'); setError(describeFailure(failure.code, failure.status));
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadSnapshot();
    return () => { mountedRef.current = false; reloadControllerRef.current?.abort(); };
  }, [root, connectionId, connectionScope]);

  const openInApp = async () => {
    if (!snapshot) return;
    const documentFile = new File([snapshot.content], 'agent.md', { type: 'text/markdown;charset=utf-8' });
    try {
      if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [documentFile] }))) {
        await navigator.share({ files: [documentFile], title: 'agent.md' });
        return;
      }
      const url = URL.createObjectURL(documentFile);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'agent.md';
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (failure) {
      if (failure?.name !== 'AbortError') setError(text.unavailable);
    }
  };

  const readbackConfirmation = async (submittedContent) => {
    try {
      const response = await fetch(root, { headers, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || typeof result.content !== 'string'
          || !/^[a-f0-9]{64}$/u.test(result.revision)) return null;
      return result.content === submittedContent ? { content: result.content, revision: result.revision } : null;
    } catch {
      return null;
    }
  };

  const applySaved = (result) => {
    operationSeqRef.current += 1;
    setSnapshot(result);
    setEditedRevision(null);
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
    setConflict(false);
    setError('');
    setStatus('saved');
  };

  const save = async ({ overwrite = false } = {}) => {
    if (!snapshot || !file || savingRef.current) return;
    const baseRevision = overwrite ? snapshot.revision : editedRevision;
    if (!baseRevision) { setError(text.uncertain); setStatus('ready'); return; }
    setError('');
    setConflict(false);
    if (file.size > 2 * 1024 * 1024) { setError(text.invalid); return; }
    savingRef.current = true;
    setStatus('saving');
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      savingRef.current = false;
      if (mountedRef.current) { setStatus('ready'); setError(text.invalid); }
      return;
    }
    try {
      if (!mountedRef.current) return;
      const response = await fetch(root, {
        method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_revision: baseRevision, content }),
      });
      let result = null;
      try { result = await response.json(); } catch { result = null; }
      if (!mountedRef.current) return;

      if (response.ok && result?.ok === true && /^[a-f0-9]{64}$/u.test(result.revision)) {
        applySaved({ content, revision: result.revision });
        return;
      }

      const code = result?.error_code || '';
      const outcome = classifyDocumentWrite({ status: response.status, code, effect: result?.effect_state || '' });
      if (outcome === 'conflict') {
        setConflict(true);
        setError(text.conflict);
        setStatus('ready');
        // Refresh the latest server document for review without touching the
        // user's selected file or the revision it was edited against.
        void loadSnapshot({ silent: true });
        return;
      }
      if (outcome === 'invalid') {
        setError(text.invalid); setStatus('ready'); return;
      }
      if (outcome === 'connection_changed') {
        setError(describeFailure(code, response.status)); setStatus('ready'); return;
      }
      if (outcome === 'rejected') {
        // The instance decided: a credential, a target or a permission refused
        // the save. Reading the document back cannot change that verdict.
        setError(describeFailure(code, response.status, text.refused)); setStatus('ready'); return;
      }
      if (outcome === 'not_started') {
        // The gateway proved the write never reached the instance: the document
        // is unchanged, so reading it back would only cost another round trip.
        setError(describeFailure(code, response.status, text.notStarted)); setStatus('ready'); return;
      }
      // Uncertain result (outcome_unknown, 5xx, invalid response): confirm by
      // reading the persisted document back when possible.
      const confirmed = await readbackConfirmation(content);
      if (confirmed && mountedRef.current) applySaved(confirmed);
      else if (mountedRef.current) { setStatus('ready'); setError(text.uncertain); }
    } catch {
      const confirmed = await readbackConfirmation(content);
      if (confirmed && mountedRef.current) applySaved(confirmed);
      else if (mountedRef.current) { setStatus('ready'); setError(text.uncertain); }
    } finally {
      savingRef.current = false;
    }
  };
  const onKeyDown = event => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key !== 'Tab') return;
    const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
    const first = buttons[0], last = buttons.at(-1);
    if (!first) return;
    if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return createPortal(
    <div className="agent-telegram-dialog-backdrop" onKeyDown={onKeyDown}>
      <div className="agent-telegram-dialog-surface agent-document-dialog" role="dialog" aria-modal="true"
        aria-labelledby="agent-document-title">
        <h3 id="agent-document-title">{text.title} · {agentId}</h3>
        <p>{text.intro}</p>
        {status === 'loading' ? <p role="status">{text.loading}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {status === 'saved' ? <p role="status">{text.saved}</p> : null}
        {snapshot ? <>
          <button type="button" disabled={status === 'saving'} onClick={() => void openInApp()}>{text.open}</button>
          <button type="button" disabled={status === 'saving' || status === 'loading'} onClick={() => void loadSnapshot()}>{text.reload}</button>
          <input ref={fileRef} type="file" accept=".md,text/markdown,text/plain" hidden
            onChange={event => {
              const chosen = event.target.files?.[0] || null;
              setFile(chosen);
              setError('');
              if (chosen && snapshot && !conflict) setEditedRevision(snapshot.revision);
            }} />
          <button type="button" disabled={status === 'saving'} onClick={() => fileRef.current?.click()}>{text.choose}</button>
          {file ? <p>{text.selected} {file.name}</p> : null}
          <button type="button" data-ui-variant="primary" disabled={!file || status === 'saving'}
            onClick={() => void save()}>{status === 'saving' ? text.saving : text.save}</button>
          {conflict && file ? <button type="button" data-ui-variant="danger" disabled={status === 'saving'}
            onClick={() => void save({ overwrite: true })}>{text.overwrite}</button> : null}
        </> : null}
        <button type="button" autoFocus onClick={onClose}>{text.close}</button>
      </div>
    </div>, document.querySelector('.app') || document.body,
  );
}
