import express from 'express';

const ID = /^[A-Za-z0-9_.:-]{1,160}$/u;

/** A scoped projection of PAO questions; Workbench never creates a Run here. */
export function createRunQuestionRouter({ connectionForRequest, bridgeForConnection }) {
  const router = express.Router();
  const forward = async (req, res, answer = false) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { sessionId, questionId } = req.params;
      if (!ID.test(sessionId) || (answer && !ID.test(questionId))) {
        return res.status(400).json({ ok: false, error_code: 'question_scope_invalid' });
      }
      const connection = connectionForRequest(req, 'question answer');
      const bridge = bridgeForConnection(connection, 'question answer');
      let body;
      if (answer) {
        const input = req.body;
        if (!input || typeof input !== 'object' || Array.isArray(input)
            || typeof input.idempotency_key !== 'string' || !ID.test(input.idempotency_key)
            || Object.keys(input).some(key => !['idempotency_key', 'option_id', 'text'].includes(key))
            || (input.option_id != null && (typeof input.option_id !== 'string' || !ID.test(input.option_id)))
            || typeof input.text !== 'string' || input.text.length > 4000
            || (!input.option_id && !input.text.trim())) {
          return res.status(400).json({ ok: false, error_code: 'question_answer_invalid' });
        }
        body = JSON.stringify(input);
      }
      const path = `/api/v1/sessions/${encodeURIComponent(sessionId)}/questions`
        + (answer ? `/${encodeURIComponent(questionId)}/answer` : '');
      const response = await bridge(path, { method: answer ? 'POST' : 'GET',
        headers: { Accept: 'application/json', ...(answer ? { 'Content-Type': 'application/json' } : {}) },
        ...(answer ? { body } : {}), cache: 'no-store' });
      const result = await response.json();
      return res.status(response.status).json(result);
    } catch (error) {
      return res.status(Number(error.status) || 502).json({ ok: false,
        error_code: error.code || (answer ? 'question_answer_outcome_unknown' : 'questions_unavailable') });
    }
  };
  router.get('/run-questions/:sessionId', (req, res) => forward(req, res));
  router.post('/run-questions/:sessionId/:questionId/answer', (req, res) => forward(req, res, true));
  return router;
}
