const TEXT = {
  en: { reselect:'This chat cannot use the saved local paths. Select the files again to upload them.', folder:'Folders cannot be uploaded directly. Zip the folder and upload the archive.' },
  ja: { reselect:'この会話では保存したローカルパスを使えません。ファイルを選び直してアップロードしてください。', folder:'フォルダーは直接アップロードできません。ZIP にまとめて送信してください。' },
  'zh-CN': { reselect:'此会话无法使用原来的本机路径，请重新选择文件上传。', folder:'不能直接上传文件夹，请压缩后发送。' },
  'zh-TW': { reselect:'此會話無法使用原來的本機路徑，請重新選取檔案上傳。', folder:'不能直接上傳資料夾，請壓縮後傳送。' },
};
export const attachmentTargetText = language => TEXT[language] || TEXT.en;
