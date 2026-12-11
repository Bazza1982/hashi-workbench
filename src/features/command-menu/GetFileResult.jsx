import {useRef,useState} from 'react';
import {SharedFilePreview} from '../fileshare/FileShareViews.jsx';
import {fileShareText} from '../fileshare/fileShareText.js';
import {shareMutation} from '../fileshare/fileShareClient.js';
import {FILESHARE_ID,fileShareContentUrl} from '../../../shared/fileshare_contract.js';

export function getFileResultText(language) {
  const all={
    en:{
      retained:'File received and kept in File Library.',
      pending:'The File Library copy is not ready. Retrying copies only the existing conversation attachment.',
      failed:'The File Library copy could not finish.',
      unavailable:'No verified File Library copy is available.',
      retry:'Retry library copy',reopen:'Reopen /getfile menu',
      recovery:'Review the file list again. A file is sent only after you choose it.',
      close:'Close',
    },
    ja:{
      retained:'ファイルを受信し、ファイルライブラリに保存しました。',
      pending:'ライブラリのコピーはまだ利用できません。再試行では会話の既存添付ファイルのみをコピーします。',
      failed:'ファイルライブラリへのコピーを完了できませんでした。',
      unavailable:'検証済みのファイルライブラリのコピーはありません。',
      retry:'ライブラリへの保存を再試行',reopen:'/getfile メニューを開き直す',
      recovery:'ファイル一覧をもう一度確認してください。選択するまでファイルは送信されません。',
      close:'閉じる',
    },
    'zh-CN':{
      retained:'文件已接收并保存在文件库。',
      pending:'文件库副本尚未就绪。重试仅复制会话中已有的附件。',
      failed:'文件库副本保存失败。',unavailable:'没有可用的已校验文件库副本。',
      retry:'重试保存到文件库',reopen:'重新打开 /getfile 菜单',
      recovery:'请重新查看文件列表；只有主动选择文件后才会发送。',
      close:'关闭',
    },
    'zh-TW':{
      retained:'檔案已接收並保存在檔案庫。',
      pending:'檔案庫副本尚未就緒。重試僅複製會話中已有的附件。',
      failed:'檔案庫副本儲存失敗。',unavailable:'沒有可用的已校驗檔案庫副本。',
      retry:'重試儲存至檔案庫',reopen:'重新開啟 /getfile 選單',
      recovery:'請重新查看檔案清單；只有主動選擇檔案後才會傳送。',
      close:'關閉',
    },
  };
  return all[language]||all.en;
}
export default function GetFileResult({result,language='en',onClose,onReopen}) {
  const [file,setFile]=useState(result.file),[preview,setPreview]=useState(Boolean(result.file?.available));
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState(result.error_code||(!result.file?'fileshare_source_unavailable':''));
  const flight=useRef(false),canRetry=Boolean(file&&FILESHARE_ID.test(file.file_id));
  const text=getFileResultText(language),shared=fileShareText(language);
  async function retry() {
    if(flight.current||!canRetry)return;
    flight.current=true;setBusy(true);setFailure('');
    try {
      const data=await shareMutation('/library/retry-copy','POST',{file_id:file.file_id});
      setFile(data.file);setPreview(Boolean(data.file?.available));
    } catch(error) {setFailure(error?.code||'fileshare_failed');}
    finally {flight.current=false;setBusy(false);}
  }
  async function reopen() {
    if(flight.current||!onReopen)return;
    flight.current=true;setBusy(true);
    try {await onReopen(result);onClose();}
    catch(error) {setFailure(error?.code||'command_menu_outcome_unknown');}
    finally {flight.current=false;setBusy(false);}
  }
  return <aside className="getfile-toast" data-getfile-toast="" role="status" aria-label="/getfile" aria-busy={busy}>
    <p>{file?.available?text.retained:canRetry?text.pending:text.unavailable} {file?.name}</p>
    {file?.available?<div className="command-menu-row">
      <button type="button" onClick={()=>setPreview(true)}>{shared.preview}</button>
      <a href={fileShareContentUrl(file.file_id,true)} download={file.name}>{shared.download}</a>
    </div>:canRetry?<button type="button" disabled={busy} onClick={()=>void retry()}>{text.retry}</button>:<>
      <p>{text.recovery}</p>
      {onReopen?<button type="button" disabled={busy} onClick={()=>void reopen()}>{text.reopen}</button>:null}
    </>}
    {failure?<p role="alert">{text.failed} <code>{String(failure).slice(0,200)}</code></p>:null}
    <button type="button" data-ui-variant="quiet" onClick={onClose}>{text.close}</button>
    {preview&&file?.available?<SharedFilePreview file={file} language={language} onClose={()=>setPreview(false)}/>:null}
  </aside>;
}
