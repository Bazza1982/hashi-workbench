const en = {
  move:'Move player',
  deleteVoice:'Delete voice', confirmVoiceDelete:'Delete the saved audio? The message text and conversation will stay.', voiceDeleteFailed:'Could not delete the saved audio.',
  loadFailed:'Saved readings are temporarily unavailable.',
  manual:'Manual direction',
  notSaved:'Saved audio is unavailable, so this reading was not saved. You can still listen now.',
  returnTo:'Back to reading', title:'Reading', close:'Close player', play:'Play', pause:'Pause', replay:'Replay', stop:'Stop reading', remove:'Delete recording',
  preparing:'Preparing audio…', saved:'Recording saved', partial:'Partial recording', failed:'Audio could not be prepared',
  planning:'Choosing performance direction…', notApplied:'Performance direction was not used for every part', style:'Performance direction', applied:'Performance direction used', planned:'Direction ready; preparing audio',
  unavailable:'Automatic performance unavailable; ordinary reading', plain:'Ordinary reading',
  sampled:'Direction based on excerpts of the full text', more:'Show more readings', empty:'No audio has been saved yet.',
  retained:'Saved for replay', continue:'Playback continues when you change pages', noAudio:'No audio was completed.',
  readSource:'Text read', playing:'Playing', paused:'Paused', ended:'Finished', stopped:'Stopped',
};
const zhCN = {
  move:'移动播放器',
  deleteVoice:'删除语音', confirmVoiceDelete:'确定删除这条语音的音频文件？原文和聊天记录都会保留。', voiceDeleteFailed:'语音删除失败，请稍后重试。',
  loadFailed:'暂时无法加载已保存的朗读录音。',
  manual:'手工表演指导',
  notSaved:'保存功能暂不可用，这段朗读没有保存，但现在仍可以听完。',
  returnTo:'返回朗读', title:'朗读录音', close:'关闭播放器', play:'播放', pause:'暂停', replay:'重播', stop:'停止朗读', remove:'删除录音',
  preparing:'正在准备音频…', saved:'录音已保存', partial:'部分录音', failed:'音频准备失败',
  planning:'正在判断表演方式…', notApplied:'表演指导未全部生效', style:'表演指导', applied:'表演指导已使用', planned:'指导已生成，正在准备音频',
  unavailable:'自动表演未生效，按普通方式朗读', plain:'普通朗读',
  sampled:'根据全文的节选判断表演方式', more:'显示更多朗读录音', empty:'尚无已保存音频。',
  retained:'已保存，可重播', continue:'切换页面仍会继续播放', noAudio:'尚未完成任何音频。',
  readSource:'朗读内容', playing:'正在播放', paused:'已暂停', ended:'播放完毕', stopped:'已停止',
};
const zhTW = {
  move:'移動播放器',
  deleteVoice:'刪除語音', confirmVoiceDelete:'確定刪除這則語音的音訊檔案？原文和聊天記錄都會保留。', voiceDeleteFailed:'語音刪除失敗，請稍後重試。',
  loadFailed:'暫時無法載入已儲存的朗讀錄音。',
  manual:'手動表演指導',
  notSaved:'儲存功能暫時無法使用，這段朗讀沒有儲存，但現在仍可以聽完。',
  returnTo:'返回朗讀', title:'朗讀錄音', close:'關閉播放器', play:'播放', pause:'暫停', replay:'重播', stop:'停止朗讀', remove:'刪除錄音',
  preparing:'正在準備音訊…', saved:'錄音已儲存', partial:'部分錄音', failed:'音訊準備失敗',
  planning:'正在判斷表演方式…', notApplied:'表演指導未全部生效', style:'表演指導', applied:'表演指導已使用', planned:'指導已產生，正在準備音訊',
  unavailable:'自動表演未生效，以一般方式朗讀', plain:'一般朗讀',
  sampled:'根據全文節選判斷表演方式', more:'顯示更多朗讀錄音', empty:'尚無已儲存音訊。',
  retained:'已儲存，可重播', continue:'切換頁面仍會繼續播放', noAudio:'尚未完成任何音訊。',
  readSource:'朗讀內容', playing:'正在播放', paused:'已暫停', ended:'播放完畢', stopped:'已停止',
};
const ja = {
  move:'プレーヤーを移動',
  deleteVoice:'音声を削除', confirmVoiceDelete:'音声ファイルを削除しますか？本文と会話履歴は残ります。', voiceDeleteFailed:'音声を削除できませんでした。',
  loadFailed:'保存した読み上げ録音を現在読み込めません。',
  manual:'手動の演技指示',
  notSaved:'保存を利用できないため、この読み上げは保存されませんでした。今はそのまま再生できます。',
  returnTo:'読み上げに戻る', title:'読み上げ録音', close:'プレーヤーを閉じる', play:'再生', pause:'一時停止', replay:'もう一度再生', stop:'読み上げを停止', remove:'録音を削除',
  preparing:'音声を準備中…', saved:'録音を保存しました', partial:'一部の録音', failed:'音声を準備できませんでした',
  planning:'演技方針を判断中…', notApplied:'一部の音声に演技指示が適用されていません', style:'演技指示', applied:'演技指示を適用', planned:'指示を作成済み・音声を準備中',
  unavailable:'自動演技を適用できないため通常の読み上げ', plain:'通常の読み上げ',
  sampled:'全文からの抜粋に基づく演技指示', more:'ほかの録音を表示', empty:'保存した音声はありません。',
  retained:'保存済み・再生できます', continue:'ページを切り替えても再生が続きます', noAudio:'完成した音声はありません。',
  readSource:'読み上げ内容', playing:'再生中', paused:'一時停止中', ended:'再生終了', stopped:'停止',
};
export function readingText(locale='en') {
  return ({ en, ja, 'zh-CN':zhCN, 'zh-TW':zhTW })[locale] || en;
}
