const en = { title: 'A question for you', answer: 'Your answer', send: 'Send answer',
  sending: 'Sending…', saved: 'Answer received', unknown: 'The answer has not been confirmed. Check or retry the same answer.',
  retry: 'Retry this answer', failed: 'This answer could not be accepted. Refresh the question.', refresh: 'Refresh' };
const languages = {
  en,
  ja: { title: '確認したいことがあります', answer: '回答', send: '回答を送る', sending: '送信中…',
    saved: '回答を受け取りました', unknown: '回答の受信を確認できません。同じ回答を確認または再送してください。',
    retry: '同じ回答を再送', failed: '回答を受け付けられませんでした。質問を更新してください。', refresh: '更新' },
  'zh-CN': { title: '需要您回答', answer: '您的答复', send: '提交答复', sending: '正在提交…',
    saved: '已收到答复', unknown: '答复结果尚未确认，请检查或重新提交同一答复。',
    retry: '重交同一答复', failed: '答复未获接受，请刷新问题。', refresh: '刷新' },
  'zh-TW': { title: '需要您回答', answer: '您的答覆', send: '提交答覆', sending: '正在提交…',
    saved: '已收到答覆', unknown: '答覆結果尚未確認，請檢查或重新提交同一答覆。',
    retry: '重交同一答覆', failed: '答覆未獲接受，請重新整理問題。', refresh: '重新整理' },
};
export const runQuestionText = locale => languages[locale] || en;
