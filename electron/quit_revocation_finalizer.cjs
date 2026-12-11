"use strict";

const { setTimeout: delay } = require("node:timers/promises");

function installQuitRevocationFinalizer({ app, persistRetained, flush, waitForRetry, log }) {
  let recovering = false;

  function savedForRestart() {
    try {
      return persistRetained().retained === 0;
    } catch (error) {
      log?.("ERROR", "chat_path.revocation_finalize_persist_failed", {
        exception_type: error?.constructor?.name || "Error",
      });
      return false;
    }
  }

  async function retryQuit() {
    for (;;) {
      try {
        await flush({ timeoutMs: 1500 });
      } catch (error) {
        log?.("ERROR", "chat_path.revocation_finalize_flush_failed", {
          exception_type: error?.constructor?.name || "Error",
        });
      }
      // The server may have confirmed the revocation even if local storage
      // is still unavailable. In that case nothing remains in memory.
      if (savedForRestart()) break;
      try {
        await waitForRetry();
      } catch (error) {
        log?.("ERROR", "chat_path.revocation_retry_prompt_failed", {
          exception_type: error?.constructor?.name || "Error",
        });
        await delay(15_000);
      }
      if (savedForRestart()) break;
    }
    recovering = false;
    app.quit();
  }

  app.on("will-quit", (event) => {
    // The window's closed handler has now queued every revocation. Disk-backed
    // entries can be retried on restart; only memory-only entries hold quit.
    if (!recovering && savedForRestart()) return;
    event.preventDefault();
    if (recovering) return;
    recovering = true;
    void retryQuit();
  });
}

const RETRY_COPY = {
  en: ["Workbench is waiting to finish removing access to selected files. Check local storage or the connection, then retry to quit.", "Retry and quit"],
  "zh-CN": ["Workbench 正在等待撤销所选文件的访问权限。请检查本地存储或连接，再重试退出。", "重试并退出"],
  "zh-TW": ["Workbench 正在等待撤銷所選檔案的存取權限。請檢查本機儲存空間或連線，再重試結束。", "重試並結束"],
  ja: ["選択したファイルへのアクセス権を取り消す処理が完了していません。ローカルストレージまたは接続を確認してから、終了を再試行してください。", "再試行して終了"],
};

function showQuitRevocationRetry(dialog, language) {
  const [message, retry] = RETRY_COPY[language] || RETRY_COPY.en;
  return dialog.showMessageBox({
    type: "warning",
    title: "HASHI Workbench",
    message,
    buttons: [retry],
    noLink: true,
  });
}

module.exports = { installQuitRevocationFinalizer, showQuitRevocationRetry };
