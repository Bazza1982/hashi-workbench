# Chat admission failures

HASHI owns admission and execution facts. Workbench owns display and transport
recovery, including preserving the original idempotency identity.

A server response with `retry_safe: false` ends automatic replay ownership for
that send, including a send already waiting in the recovery queue. Keep the
response for the existing failed-message UI. An ordinary transient outage keeps
the existing bounded recovery; cancellation and connection isolation are unchanged.

A typed `chat_admission_unconfirmed` response (`accepted: null`) can carry a
bounded public message and diagnostic reference. The send-error snapshot keeps
only a correctly correlated message without control characters. React renders
it as text. Invalid details use the existing localized unknown-result message;
they never imply that the action was rejected or authorize another send.

Checks cover initial HTTP 503/429 uncertainty, queued uncertainty, response
preservation, the error snapshot and localized fallbacks, alongside the original
connection recovery regressions. Source verification, NP adoption and production
release remain separate.
