const messages = {
  en: ['Checking Workbench…', 'Pausing Workbench…', 'Workbench is paused. Resume it in HASHI Hub.', 'You’re out of compute time. Top up in HASHI Hub to continue.', 'Your session has expired. Sign in again.', 'Workbench is temporarily unavailable. Retrying…', 'Reconnecting…', 'Reopen Workbench from HASHI Hub.', 'Return to HASHI Hub'],
  'zh-CN': ['正在获取工作台状态…', '正在暂停工作台…', '工作台已暂停。请返回 HASHI Hub 恢复使用。', '算力时长已用完，请前往 HASHI Hub 充值后继续。', '登录已过期，请重新登录。', '工作台暂时无法使用，正在重试…', '正在重新连接…', '请从 HASHI Hub 重新打开工作台。', '返回 HASHI Hub'],
  'zh-TW': ['正在取得工作台狀態…', '正在暫停工作台…', '工作台已暫停。請返回 HASHI Hub 恢復使用。', '算力時數已用完，請前往 HASHI Hub 儲值後繼續。', '登入已過期，請重新登入。', '工作台暫時無法使用，正在重試…', '正在重新連線…', '請從 HASHI Hub 重新開啟工作台。', '返回 HASHI Hub'],
  ja: ['状態を確認中…', '一時停止中…', '一時停止しました。HASHI Hub で再開してください。', '利用時間がなくなりました。HASHI Hub でチャージしてください。', '再度ログインしてください。', '現在利用できません。再試行中…', '再接続中…', 'HASHI Hub から開き直してください。', 'HASHI Hub に戻る'],
  ko: ['상태 확인 중…', '일시 정지 중…', '일시 정지되었습니다. HASHI Hub에서 다시 시작하세요.', '사용 시간이 끝났습니다. HASHI Hub에서 충전하세요.', '다시 로그인하세요.', '일시적으로 사용할 수 없습니다. 재시도 중…', '다시 연결 중…', 'HASHI Hub에서 다시 여세요.', 'HASHI Hub로 돌아가기'],
  fr: ['Vérification…', 'Mise en pause…', 'En pause. Reprenez dans HASHI Hub.', 'Temps de calcul épuisé. Rechargez dans HASHI Hub.', 'Session expirée. Reconnectez-vous.', 'Indisponible. Nouvel essai…', 'Reconnexion…', 'Rouvrez depuis HASHI Hub.', 'Retour à HASHI Hub'],
  de: ['Status wird geprüft…', 'Wird pausiert…', 'Pausiert. In HASHI Hub fortsetzen.', 'Rechenzeit verbraucht. In HASHI Hub aufladen.', 'Sitzung abgelaufen. Bitte erneut anmelden.', 'Vorübergehend nicht verfügbar. Erneuter Versuch…', 'Verbindung wird wiederhergestellt…', 'Über HASHI Hub erneut öffnen.', 'Zurück zu HASHI Hub'],
  ru: ['Проверяем состояние…', 'Приостановка…', 'Работа приостановлена. Продолжите в HASHI Hub.', 'Время закончилось. Пополните баланс в HASHI Hub.', 'Сеанс истёк. Войдите снова.', 'Временно недоступно. Повторная попытка…', 'Повторное подключение…', 'Откройте снова через HASHI Hub.', 'Вернуться в HASHI Hub'],
  ar: ['جارٍ التحقق…', 'جارٍ الإيقاف المؤقت…', 'توقف العمل مؤقتًا. استأنف من HASHI Hub.', 'انتهى وقت الحوسبة. اشحن رصيدك في HASHI Hub.', 'انتهت الجلسة. سجل الدخول مجددًا.', 'غير متاح مؤقتًا. نحاول مجددًا…', 'جارٍ إعادة الاتصال…', 'أعد الفتح من HASHI Hub.', 'العودة إلى HASHI Hub'],
};

export function hubPresenceText(language) {
  const [checking,pausing,paused,empty,signedOut,unavailable,reconnecting,changed,back] =
    messages[language === 'zh' ? 'zh-CN' : language] ?? messages.en;
  return { checking, pausing, paused, empty, 'signed-out': signedOut, unavailable, reconnecting, changed, back };
}
