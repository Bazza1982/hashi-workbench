const en={
 browse:'Browse',sourceGroup:'Sources',collectSettings:'Collection settings',view:'Layout',

 contentToggle:'Content indexing',contentToggleHint:'Makes text inside documents, images and recordings searchable.',mediaToggle:'Image recognition and recording transcription',computeToggle:'Allow the LAN Compute service',sectionContent:'Search and processing',sectionRetention:'Recycle bin',
 all:'All files',favorites:'Favorites',recent:'Recent',trash:'Recycle bin',folders:'Folders',newFolder:'New folder',savedViews:'Saved views',saveView:'Save this view',
 filters:'Filters',apply:'Apply',reset:'Reset',source:'Source',direction:'Direction',sent:'User sent',received:'Agent sent',manual:'Manual upload',agent:'Agent',
 type:'File type',date:'Date',today:'Today',yesterday:'Yesterday',last7:'Last 7 days',lastWeek:'Last week',thisMonth:'This month',from:'From',to:'Until (exclusive)',
 tag:'Tags',notes:'Notes',details:'Details',original:'Original name',provenance:'Original messages',openSource:'Open original message',sourceUnavailable:'The original message is unavailable. Retained copies remain available.',
 content:'Searchable content',ready:'Indexed',partial:'Partly indexed',pending:'Waiting for indexing',failed:'Indexing failed',unavailable:'Content indexing unavailable',
 retained:'Retained copy',reference:'Host reference',waiting:'Waiting for copy',missing:'Source unavailable',restore:'Restore',purge:'Delete permanently',
 trashConfirm:'Move to the recycle bin? Originals and downloads on other devices remain unchanged.',purgeConfirm:'Permanently remove this library copy and its search index? This cannot be undone. Historical collection will not add it again.',
 favorite:'Favorite',unfavorite:'Remove favorite',organize:'Organize',version:'Version group',parent:'Parent folder',removeFolder:'Remove folder classification',removeView:'Remove saved view',
 list:'List',grid:'Grid',group:'Group by',none:'None',oldest:'Oldest first',duration:'Duration',viewed:'Recently viewed',previous:'Previous page',next:'Next page',
 selectPage:'Select this page',selectFiltered:'Select all matching files',batch:'Batch action',batchResult:'Batch result',succeeded:'Succeeded',errors:'Failed',retryFailed:'Retry failed items',unknown:'Result unconfirmed; refresh before retrying',

 processingTarget:'Processing connection',processingHint:'Media processing uses the selected HASHI configuration. It never sends files to a cloud service automatically.',
 storage:'Storage on this host',derived:'Search index',retentionDays:'Days in recycle bin',
 sync:'Collection progress',complete:'History collected; watching for new files',running:'Collecting',blocked:'Collection unavailable',unindexed:'Files not fully indexed',searchIncomplete:'Search reached its limit. Narrow the filters.',
 resume:'Resume upload',resumeHint:'Select the same file again. Saved chunks are checked before continuing.',pausedUpload:'Upload paused; completed chunks are saved.',mismatch:'This file does not match the saved upload.',cancelUpload:'Cancel this upload',uploads:'Unfinished uploads',
 saveCopy:'Save a retained copy',offline:'Available on this device',saveOffline:'Keep on this device',removeOffline:'Remove device copy',offlineHint:'Offline view shows only files explicitly saved on this device. The host cannot be changed while disconnected.',
 offlineUnavailable:'Device storage is unavailable or full.',offlineLimit:'A device copy can be at most 256 MB; use Download for larger files.',offlineSize:'Device copies',
 searchHelp:'Search names, message text, documents, images and transcripts. Example: last week Alice videos.',
 play:'Play',pause:'Pause',stop:'Close player',back15:'Back 15 seconds',forward15:'Forward 15 seconds',speed:'Playback speed',queue:'Play selected audio in order',playError:'This browser could not play the recording.',
 matches:'Content matches',location:'Location',count:'files',include:'Include',sizeFrom:'Minimum bytes',sizeTo:'Maximum bytes',durationFrom:'Minimum seconds',durationTo:'Maximum seconds',
 copiedOffline:'Saved on this device.',newName:'Display name',sourceHistory:'Original message history',readOnlyHistory:'Read-only history. This does not change the current conversation.',externalCopies:'Downloaded and offline copies on other devices are managed on those devices.'};
const zhCN={
 browse:'浏览',sourceGroup:'来源',collectSettings:'跨机收集设置',view:'布局',

 contentToggle:'内容索引',contentToggleHint:'让文档、图片和录音里的文字可以被搜索。',mediaToggle:'图片识别与录音转写',computeToggle:'允许使用局域网 Compute 服务',sectionContent:'搜索与处理',sectionRetention:'回收站',
 all:'全部文件',favorites:'收藏',recent:'最近查看',trash:'回收站',folders:'文件夹',newFolder:'新建文件夹',savedViews:'保存的视图',saveView:'保存当前视图',
 filters:'筛选',apply:'应用',reset:'重置',source:'来源',direction:'发送方向',sent:'用户发送',received:'智能体发送',manual:'手动上传',agent:'智能体',
 type:'文件类型',date:'日期',today:'今天',yesterday:'昨天',last7:'近七天',lastWeek:'上周',thisMonth:'本月',from:'从',to:'至（不含该日）',
 tag:'标签',notes:'备注',details:'详情',original:'原始名称',provenance:'原始消息',openSource:'打开原始消息',sourceUnavailable:'原始消息暂时不可用，已保存的副本仍可查看。',
 content:'可搜索内容',ready:'已索引',partial:'部分已索引',pending:'等待索引',failed:'索引失败',unavailable:'内容暂不可索引',
 retained:'已保存副本',reference:'Workbench 引用',waiting:'等待保存副本',missing:'来源不可用',restore:'恢复',purge:'永久删除',
 trashConfirm:'移入回收站？原件和其他设备上的下载不会改变。',purgeConfirm:'永久删除此资料库副本及其搜索索引？此操作无法撤销，历史收集也不会把它加回来。',
 favorite:'收藏',unfavorite:'取消收藏',organize:'整理',version:'版本组',parent:'上级文件夹',removeFolder:'移除文件夹分类',removeView:'移除保存的视图',
 list:'列表',grid:'网格',group:'分组方式',none:'不分组',oldest:'最早优先',duration:'时长',viewed:'最近查看',previous:'上一页',next:'下一页',
 selectPage:'选择本页',selectFiltered:'选择全部筛选结果',batch:'批量操作',batchResult:'批量结果',succeeded:'成功',errors:'失败',retryFailed:'重试失败项',unknown:'结果尚未确认，请先刷新核对',

 processingTarget:'处理连接',processingHint:'媒体处理使用所选 HASHI 的配置，不会自动把文件发送到云端。',
 storage:'Workbench 存储',derived:'搜索索引',retentionDays:'回收站保留天数',
 sync:'收集进度',complete:'历史已收集，继续接收新增文件',running:'正在收集',blocked:'暂时无法收集',unindexed:'尚未完整索引的文件',searchIncomplete:'搜索达到数量限制，请缩小筛选范围。',
 resume:'继续上传',resumeHint:'请重新选择同一个文件，核对已保存的分片后继续。',pausedUpload:'上传已暂停，完成的分片已保存。',mismatch:'所选文件与原上传不匹配。',cancelUpload:'取消此上传',uploads:'未完成的上传',
 saveCopy:'保存为资料库副本',offline:'本设备可离线查看',saveOffline:'保存在本设备',removeOffline:'移除本设备副本',offlineHint:'离线时只显示主动保存在本设备的文件，暂时无法修改 Workbench 资料库。',
 offlineUnavailable:'本设备存储不可用或空间不足。',offlineLimit:'本设备副本上限为 256 MB，更大文件请使用下载。',offlineSize:'本设备副本',
 searchHelp:'搜索名称、消息、文档、图片和转写。例：上周 Alice 的视频。',
 play:'播放',pause:'暂停',stop:'关闭播放器',back15:'后退15秒',forward15:'前进15秒',speed:'播放速度',queue:'按顺序播放所选音频',playError:'浏览器暂时无法播放此录音。',
 matches:'内容匹配',location:'位置',count:'个文件',include:'包含',sizeFrom:'最小字节数',sizeTo:'最大字节数',durationFrom:'最短秒数',durationTo:'最长秒数',
 copiedOffline:'已保存在本设备。',newName:'显示名称',sourceHistory:'原始消息历史',readOnlyHistory:'只读历史，不会改变当前会话。',externalCopies:'其他设备上的下载和离线副本，请在相应设备管理。'};
const zhTW={
 browse:'瀏覽',sourceGroup:'來源',collectSettings:'跨機收集設定',view:'版面',

 contentToggle:'內容索引',contentToggleHint:'讓文件、圖片和錄音裡的文字可以被搜尋。',mediaToggle:'圖片辨識與錄音轉寫',computeToggle:'允許使用區域網路 Compute 服務',sectionContent:'搜尋與處理',sectionRetention:'資源回收筒',
 all:'全部檔案',favorites:'收藏',recent:'最近查看',trash:'資源回收筒',folders:'資料夾',newFolder:'新增資料夾',savedViews:'已儲存檢視',saveView:'儲存目前檢視',
 filters:'篩選',apply:'套用',reset:'重設',source:'來源',direction:'傳送方向',sent:'使用者傳送',received:'智慧體傳送',manual:'手動上傳',agent:'智慧體',
 type:'檔案類型',date:'日期',today:'今天',yesterday:'昨天',last7:'近七天',lastWeek:'上週',thisMonth:'本月',from:'從',to:'至（不含該日）',
 tag:'標籤',notes:'備註',details:'詳細資料',original:'原始名稱',provenance:'原始訊息',openSource:'開啟原始訊息',sourceUnavailable:'原始訊息暫時無法使用，已儲存的副本仍可查看。',
 content:'可搜尋內容',ready:'已索引',partial:'部分已索引',pending:'等待索引',failed:'索引失敗',unavailable:'內容暫時無法索引',
 retained:'已儲存副本',reference:'Workbench 參照',waiting:'等待儲存副本',missing:'來源無法使用',restore:'還原',purge:'永久刪除',
 trashConfirm:'移至資源回收筒？原件與其他裝置上的下載不會改變。',purgeConfirm:'永久刪除此資料庫副本及其搜尋索引？此操作無法復原，歷史收集也不會將它加回。',
 favorite:'收藏',unfavorite:'取消收藏',organize:'整理',version:'版本群組',parent:'上層資料夾',removeFolder:'移除資料夾分類',removeView:'移除已儲存檢視',
 list:'清單',grid:'網格',group:'分組方式',none:'不分組',oldest:'最早優先',duration:'時長',viewed:'最近查看',previous:'上一頁',next:'下一頁',
 selectPage:'選取本頁',selectFiltered:'選取全部篩選結果',batch:'批次操作',batchResult:'批次結果',succeeded:'成功',errors:'失敗',retryFailed:'重試失敗項目',unknown:'結果尚未確認，請先重新整理核對',

 processingTarget:'處理連線',processingHint:'媒體處理使用所選 HASHI 的設定，不會自動將檔案傳送至雲端。',
 storage:'Workbench 所在電腦儲存空間',derived:'搜尋索引',retentionDays:'回收筒保留天數',
 sync:'收集進度',complete:'歷史已收集，繼續接收新增檔案',running:'正在收集',blocked:'暫時無法收集',unindexed:'尚未完整索引的檔案',searchIncomplete:'搜尋達到數量限制，請縮小篩選範圍。',
 resume:'繼續上傳',resumeHint:'請重新選取同一個檔案，核對已儲存分片後繼續。',pausedUpload:'上傳已暫停，完成的分片已儲存。',mismatch:'所選檔案與原上傳不相符。',cancelUpload:'取消此上傳',uploads:'未完成的上傳',
 saveCopy:'儲存為資料庫副本',offline:'本裝置可離線查看',saveOffline:'儲存在本裝置',removeOffline:'移除本裝置副本',offlineHint:'離線時只顯示主動儲存在本裝置的檔案，暫時無法修改 Workbench 資料庫。',
 offlineUnavailable:'本裝置儲存空間無法使用或不足。',offlineLimit:'本裝置副本上限為 256 MB，較大檔案請使用下載。',offlineSize:'本裝置副本',
 searchHelp:'搜尋名稱、訊息、文件、圖片與轉寫。例如：上週 Alice 的影片。',
 play:'播放',pause:'暫停',stop:'關閉播放器',back15:'後退15秒',forward15:'前進15秒',speed:'播放速度',queue:'依序播放所選音訊',playError:'瀏覽器暫時無法播放此錄音。',
 matches:'內容相符',location:'位置',count:'個檔案',include:'包含',sizeFrom:'最小位元組數',sizeTo:'最大位元組組數',durationFrom:'最短秒數',durationTo:'最長秒數',
 copiedOffline:'已儲存在本裝置。',newName:'顯示名稱',sourceHistory:'原始訊息歷史',readOnlyHistory:'唯讀歷史，不會改變目前對話。',externalCopies:'其他裝置上的下載與離線副本，請在相應裝置管理。'};
const ja={
 browse:'参照',sourceGroup:'送信元',collectSettings:'収集設定',view:'レイアウト',

 contentToggle:'内容の索引',contentToggleHint:'文書・画像・録音の文字を検索できるようにします。',mediaToggle:'画像認識と録音の文字起こし',computeToggle:'LAN の Compute サービスを許可',sectionContent:'検索と処理',sectionRetention:'ごみ箱',
 all:'すべてのファイル',favorites:'お気に入り',recent:'最近開いた項目',trash:'ごみ箱',folders:'フォルダー',newFolder:'新しいフォルダー',savedViews:'保存した表示',saveView:'現在の表示を保存',
 filters:'絞り込み',apply:'適用',reset:'リセット',source:'送信元',direction:'送信方向',sent:'ユーザーから',received:'エージェントから',manual:'手動アップロード',agent:'エージェント',
 type:'ファイルの種類',date:'日付',today:'今日',yesterday:'昨日',last7:'過去7日間',lastWeek:'先週',thisMonth:'今月',from:'開始',to:'終了（当日は含まない）',
 tag:'タグ',notes:'メモ',details:'詳細',original:'元の名前',provenance:'元のメッセージ',openSource:'元のメッセージを開く',sourceUnavailable:'元のメッセージを確認できません。保存済みのコピーは利用できます。',
 content:'検索可能な内容',ready:'索引済み',partial:'一部索引済み',pending:'索引待ち',failed:'索引に失敗',unavailable:'内容を索引できません',
 retained:'保存済みコピー',reference:'ホスト参照',waiting:'コピー待ち',missing:'送信元を利用できません',restore:'復元',purge:'完全に削除',
 trashConfirm:'ごみ箱に移動しますか？原本と他の端末のダウンロードは変更されません。',purgeConfirm:'ライブラリーのコピーと検索索引を完全に削除しますか？元に戻せず、履歴の収集でも復活しません。',
 favorite:'お気に入りに追加',unfavorite:'お気に入りから外す',organize:'整理',version:'バージョングループ',parent:'親フォルダー',removeFolder:'フォルダーの分類を削除',removeView:'保存した表示を削除',
 list:'一覧',grid:'グリッド',group:'グループ化',none:'なし',oldest:'古い順',duration:'長さ',viewed:'最近開いた順',previous:'前のページ',next:'次のページ',
 selectPage:'このページを選択',selectFiltered:'一致するすべてを選択',batch:'一括操作',batchResult:'一括操作の結果',succeeded:'成功',errors:'失敗',retryFailed:'失敗した項目を再試行',unknown:'結果を確認できません。更新してから再試行してください',

 processingTarget:'処理する接続',processingHint:'選択したHASHIの設定を使います。ファイルを自動でクラウドに送信しません。',
 storage:'ホストの保存容量',derived:'検索索引',retentionDays:'ごみ箱の保存日数',
 sync:'収集の進捗',complete:'履歴の収集完了、新しいファイルを監視中',running:'収集中',blocked:'収集できません',unindexed:'索引が完了していないファイル',searchIncomplete:'検索上限に達しました。条件を絞ってください。',
 resume:'アップロードを再開',resumeHint:'同じファイルを選び直してください。保存済みチャンクを確認して続行します。',pausedUpload:'一時停止しました。完了した部分は保存されています。',mismatch:'選択したファイルが保存済みのアップロードと一致しません。',cancelUpload:'このアップロードを取り消す',uploads:'未完了のアップロード',
 saveCopy:'ライブラリーにコピーを保存',offline:'この端末でオフライン閲覧可能',saveOffline:'この端末に保存',removeOffline:'端末のコピーを削除',offlineHint:'オフラインでは、この端末に明示的に保存したファイルだけを表示します。ホストは変更できません。',
 offlineUnavailable:'端末の保存領域を利用できないか、容量が不足しています。',offlineLimit:'端末のコピーは256 MBまでです。大きいファイルはダウンロードしてください。',offlineSize:'端末のコピー',
 searchHelp:'名前、メッセージ、文書、画像、文字起こしを検索。例：先週 Alice ビデオ。',
 play:'再生',pause:'一時停止',stop:'プレーヤーを閉じる',back15:'15秒戻る',forward15:'15秒進む',speed:'再生速度',queue:'選択した音声を順番に再生',playError:'このブラウザーで録音を再生できません。',
 matches:'一致する内容',location:'位置',count:'ファイル',include:'含む',sizeFrom:'最小バイト数',sizeTo:'最大バイト数',durationFrom:'最小秒数',durationTo:'最大秒数',
 copiedOffline:'この端末に保存しました。',newName:'表示名',sourceHistory:'元のメッセージ履歴',readOnlyHistory:'読み取り専用の履歴です。現在の会話を変更しません。',externalCopies:'他の端末のダウンロードとオフラインコピーは、その端末で管理してください。'};
const kinds={
 en:['Images','Converted images','Videos','Audio','PDF','Documents','Workbooks','Slides','Text','Web pages','Archives','Other'],
 'zh-CN':['图片','转换图片','视频','音频','PDF','文档','工作簿','幻灯片','文本','网页','压缩包','其他'],
 'zh-TW':['圖片','轉換圖片','影片','音訊','PDF','文件','活頁簿','投影片','文字','網頁','壓縮檔','其他'],
 ja:['画像','変換画像','動画','音声','PDF','文書','ブック','スライド','テキスト','ウェブページ','圧縮ファイル','その他']};
const kindKeys=['image','image-converted','video','audio','pdf','document','workbook','slides','text','web','archive','unsupported'];
for(const [locale,table]of Object.entries({en,'zh-CN':zhCN,'zh-TW':zhTW,ja}))table.kinds=Object.fromEntries(kindKeys.map((key,index)=>[key,kinds[locale][index]]));
for(const [table,labels]of [[en,['Full screen','Zoom','Rotate','Edit folder']],[zhCN,['全屏','缩放','旋转','编辑资料夹']],[zhTW,['全螢幕','縮放','旋轉','編輯資料夾']],[ja,['全画面','ズーム','回転','フォルダーを編集']]])['fullscreen','zoom','rotate','editFolder'].forEach((key,index)=>table[key]=labels[index]);
for(const [table,label]of [[en,'Remove from this folder'],[zhCN,'从此资料夹移除'],[zhTW,'從此資料夾移除'],[ja,'このフォルダーから外す']])table.removeFromFolder=label;
for(const [table,labels]of [[en,['This page','Matching','Library']],[zhCN,['本页','筛选结果','全库']],[zhTW,['本頁','篩選結果','全庫']],[ja,['このページ','一致する項目','ライブラリー']]])['pageCount','matchedCount','libraryCount'].forEach((key,index)=>table[key]=labels[index]);
en.inputUnavailable='The browser could not read this file. Select it again; completed chunks are preserved.';
zhCN.inputUnavailable='浏览器未能读取此文件，请重新选择；已完成的分片已保留。';
zhTW.inputUnavailable='瀏覽器無法讀取此檔案，請重新選取；已完成的分片已保留。';
ja.inputUnavailable='ブラウザーでファイルを読み取れません。選び直してください。完了した部分は保存されています。';
for(const [table,labels]of [
 [en,['All agents','All sources','From','To','Name','Size','Actions','Select all on this page']],
 [zhCN,['全部智能体','全部来源','来自','发给','文件名','大小','操作','全选本页']],
 [zhTW,['全部智慧體','全部來源','來自','傳送給','檔案名稱','大小','操作','全選本頁']],
 [ja,['すべてのエージェント','すべての送信元','受信','送信','名前','サイズ','操作','このページをすべて選択']],
])['allAgents','allSources','fromAgent','toAgent','colName','colSize','colActions','selectAllPage'].forEach((key,index)=>table[key]=labels[index]);
const issueKeys=['state','index','quota','denied','changed','unsupported','missing','media','timestamps','busy','input','copy','ocrUnavailable','ocrError','ocrTimeout'];
const issueText={
 en:['The preserved library record cannot be read. Check storage before retrying.','Content search is unavailable; retained files are preserved.','Storage or catalogue limits have been reached. Free space or reduce the library before retrying.','The source rejected access. Check connection permissions; retained copies are unaffected.','The source or processing settings changed. Confirm the intended settings before retrying; old work is not retargeted.','This HASHI does not support attachment collection yet. Update it before retrying.','The original attachment is unavailable. Retained library copies remain usable.','Enable media processing and select a processing connection in Collection settings.','Text is searchable, but this service returned no timestamps for seeking.','Processing is busy. Try again shortly; retained files are preserved.','Check the selected filters and entered values, then try again.','The downloaded bytes do not match the source. No unverified copy was published.',"Image text recognition is unavailable on the selected HASHI. Check its OCR runtime; retained files remain usable.","Image text recognition failed. Check the processing service's diagnostic log; retained files remain usable.","Image text recognition exceeded its time limit. Try a smaller image or check the processing service."],
 'zh-CN':['资料库原记录无法读取，已保留。请检查存储后重试。','内容搜索暂不可用，文件副本仍保留。','存储或目录达到限制，请腾出空间或减少资料库条目后重试。','来源拒绝读取，请检查连接权限；已保存的副本不受影响。','来源或处理设置已变更，请确认设置后重试；旧任务不会转到新来源。','此 HASHI 尚不支持附件收集，请更新该连接后重试。','原附件暂不可用，已保存的资料库副本仍可使用。','请在“跨机收集设置”中启用媒体处理，并选择处理连接。','文字可以搜索，但服务未提供时间分段，无法跳到对应秒数。','处理服务正忙，请稍后重试；文件副本仍保留。','请检查所选筛选条件和输入内容后重试。','取回字节与来源校验不符，未发布未经校验的副本。',"所选 HASHI 的图片文字识别暂不可用，请检查识别运行环境；文件副本仍可使用。","图片文字识别失败，请检查处理服务的诊断日志；文件副本仍可使用。","图片文字识别超时，请尝试较小图片或检查处理服务。"],
 'zh-TW':['資料庫原記錄無法讀取，已保留。請檢查儲存空間後重試。','內容搜尋暫時無法使用，檔案副本仍保留。','儲存空間或目錄達到限制，請清出空間或減少資料庫項目後重試。','來源拒絕讀取，請檢查連線權限；已儲存副本不受影響。','來源或處理設定已變更，請確認設定後重試；舊工作不會移至新來源。','此 HASHI 尚不支援附件收集，請更新該連線後重試。','原附件暫時無法使用，已儲存的資料庫副本仍可使用。','請在「跨機收集設定」啟用媒體處理，並選擇處理連線。','文字可搜尋，但服務未提供時間分段，無法跳至對應秒數。','處理服務忙碌，請稍後重試；檔案副本仍保留。','請檢查所選篩選條件與輸入內容後重試。','取回的位元組與來源校驗不符，未發佈未驗證副本。',"所選 HASHI 的圖片文字辨識暫時無法使用，請檢查辨識執行環境；檔案副本仍可使用。","圖片文字辨識失敗，請檢查處理服務的診斷記錄；檔案副本仍可使用。","圖片文字辨識逾時，請嘗試較小圖片或檢查處理服務。"],
 ja:['保存したライブラリー記録を読み取れません。保存領域を確認して再試行してください。','内容検索を利用できません。保存済みファイルは保持されています。','保存容量または登録上限に達しました。空き容量や項目数を確認してください。','送信元がアクセスを拒否しました。接続権限を確認してください。保存済みコピーは影響を受けません。','送信元または処理設定が変わりました。設定を確認して再試行してください。以前の処理を別の送信元へ切り替えません。','このHASHIはまだ添付収集に対応していません。更新して再試行してください。','元の添付を利用できません。保存済みコピーは引き続き利用できます。','収集設定でメディア処理を有効にし、処理接続を選んでください。','テキストは検索できますが、サービスが時刻を返していないため該当時刻へ移動できません。','処理が混み合っています。後ほど再試行してください。保存済みファイルは保持されています。','絞り込み条件と入力内容を確認して再試行してください。','取得したデータが送信元と一致しません。未確認のコピーは公開していません。',"選択したHASHIで画像文字認識を利用できません。OCR実行環境を確認してください。保存済みファイルは利用できます。","画像文字認識に失敗しました。処理サービスの診断ログを確認してください。保存済みファイルは利用できます。","画像文字認識が時間制限を超えました。小さい画像を試すか、処理サービスを確認してください。"]};
for(const [locale,table]of Object.entries({en,'zh-CN':zhCN,'zh-TW':zhTW,ja}))table.issues=Object.fromEntries(issueKeys.map((key,index)=>[key,issueText[locale][index]]));
export function fileLibraryFailureText(code,text,baseText){
 const map={fileshare_state_unreadable:'state',fileshare_index_unreadable:'index',fileshare_quota_exceeded:'quota',fileshare_limit:'quota',fileshare_source_denied:'denied',fileshare_source_changed:'changed',fileshare_processing_target_changed:'changed',fileshare_catalogue_unsupported:'unsupported',fileshare_not_found:'missing',fileshare_source_unavailable:'missing',fileshare_processing_not_enabled:'media',fileshare_processing_unavailable:'media',fileshare_ocr_unavailable:'ocrUnavailable',fileshare_ocr_error:'ocrError',fileshare_ocr_timeout:'ocrTimeout',fileshare_timestamps_unavailable:'timestamps',fileshare_preview_busy:'busy',fileshare_processing_busy:'busy',fileshare_request_invalid:'input',fileshare_date_invalid:'input',fileshare_folder_cycle:'input',fileshare_request_too_large:'input',fileshare_copy_mismatch:'copy'};
 if(code==='fileshare_content_limit'||code==='fileshare_preview_limit')return baseText.previewLimit;
 return text.issues[map[code]]||baseText.error;
}
export function fileLibraryText(language='en'){return ({'zh-CN':zhCN,'zh-TW':zhTW,ja})[language]||en;}
