const en = { title: 'A question for you', answer: 'Your answer', send: 'Send answer',
  sending: 'Sending…', saved: 'Answer received', unknown: 'The answer has not been confirmed. Check or retry the same answer.',
  retry: 'Retry this answer', failed: 'This answer could not be accepted. Refresh the question.', refresh: 'Refresh' };
const languages = {
  en,
  ja: { title: '確認したいことがあります', answer: '回答', send: '回答を送る', sending: '送信中…',
    saved: '回答を受け取りました', unknown: '回答の受信を確認できません。同じ回答を確認または再送してください。',
    retry: '同じ回答を再送', failed: '回答を受け付けられませんでした。質問を更新してください。', refresh: '更新' },
  'zh-CN': { title: '等待您回答', answer: '您的答复', send: '确认回答', sending: '正在提交…',
    saved: '已回答', unknown: '答复结果尚未确认，请检查或重新提交同一答复。',
    retry: '重交同一答复', failed: '答复未获接受，请刷新问题。', refresh: '刷新' },
  'zh-TW': { title: '等待您回答', answer: '您的答覆', send: '提交答覆', sending: '正在提交…',
    saved: '已回答', unknown: '答覆結果尚未確認，請檢查或重新提交同一答覆。',
    retry: '重交同一答覆', failed: '答覆未獲接受，請重新整理問題。', refresh: '重新整理' },
};
const prompts = {
  en: ['Write my own answer', 'Choose or write an answer', 'Choose one', 'Continue original task', 'Stop immediately'],
  ja: ['自分で入力', '選択または入力してください', '一つ選択', '元のタスクを続行', '今すぐ停止'],
  'zh-CN': ['自己填写', '选择一项或自己填写', '选择一项', '继续原任务', '立即停止'],
  'zh-TW': ['自行填寫', '選擇一項或自行填寫', '選擇一項', '繼續原任務', '立即停止'],
};
export function runQuestionText(locale) {
  const key = Object.hasOwn(languages, locale) ? locale : 'en';
  const [custom, hint, pick, continueTask, stop] = prompts[key];
  return { ...languages[key], locale: key, custom, hint, pick, continueTask, stop };
}
