# HASHI Workbench observability

This document defines the Workbench logging contract. The goal is **forensic debuggability without making logging part of the failure**: a developer should be able to reconstruct what the user did, what Workbench decided, where time was spent, what fallback was used, and what evidence is missing.

## 1. Principles

1. **Metadata is always on.** State transitions, identities, counts, status codes, retry reasons, revisions and durations are normal diagnostic metadata.
2. **User/workspace content is opt-in.** Chat text, request bodies, response bodies, stacks and other content-bearing values are stored only when debug content logging is explicitly enabled.
3. **One action should be traceable end to end.** Renderer interaction IDs, trace IDs, correlation IDs and request/request-run identities are preserved wherever the protocol exposes them.
4. **Logging must not distort Workbench.** Normal JSONL writes are queued and batched. Outbound observation never consumes streaming or unknown/large response bodies merely to log them.
5. **An ACK means persisted or deliberately filtered.** Renderer telemetry is retried locally until the server confirms that every event in the batch was either actually written or dropped by the log-diet filter; the acknowledgement reports both counts.
6. **High-frequency behaviour is logged by decisions, not raw pixels/content.** For example scroll diagnostics record programmatic reposition reasons and before/after positions, not every pixel of a touch gesture.
7. **Normal traffic is summarized; slow and failed traffic remains exact.** Routine fast fetches, ordinary browser event delay and repeatable no-change transcript decisions are aggregated into bounded ten-second distributions. Requests attached to a user interaction, requests taking at least one second, errors and browser stalls of at least 250 ms retain individual trace evidence.

## 2. Structured JSONL schema

`debug_log.cjs` writes schema version 3 entries. Important top-level fields are:

- `event_id`: unique diagnostic event identity.
- `run_id`: Workbench process/run identity.
- `sequence`: component-local increasing sequence.
- `at`: wall-clock UTC time.
- `monotonic_ms`: monotonic time since logger creation.
- `component`: logger/component name.
- `severity`: `info`, `warning`, `error` or `critical`.
- `event`: stable event name.
- `correlation_id`: transport/request correlation identity.
- `trace_id`, `span_id`, `parent_span_id`: cross-layer tracing identities when available.
- `interaction_id`: renderer human-interaction identity when available.
- `pid`: process identity.
- `details`: sanitized ordinary diagnostic metadata.
- `diagnostics`: safe metadata promoted from otherwise content-bearing payloads.
- `debug_content`: optional content-bearing payload, present only when explicit content logging is enabled.

The writer also exposes health information (`queue_depth`, dropped count and write failures), and the server emits process/event-loop health samples.

## 3. Log locations and retention

The logger uses this precedence:

1. `HASHI_WORKBENCH_OBSERVABILITY_DIR`
2. `<HASHI_WORKBENCH_STATE_DIR>/logs`
3. repository-local `state/logs` fallback

Each JSONL component log rotates at approximately 10 MiB, keeps four backups and removes backups older than 72 hours by default. The bounds can be tuned with `HASHI_WORKBENCH_LOG_MAX_BYTES`, `HASHI_WORKBENCH_LOG_BACKUPS` and `HASHI_WORKBENCH_LOG_RETENTION_HOURS` (24--168 hours). The WSL launcher additionally keeps the most recent five raw startup/console logs instead of truncating the only prior copy on every restart.

Disk hygiene also reclaims `workbench-stall-*.etl` traces older than 14 days from `<state>/diagnostics` (where they are written) and from `<state>/logs`; files inside the 60-second write grace window are kept.

## 3a. Log diet

By default Workbench keeps the JSONL journals lean and records the exceptional instead of the routine:

- `upstream.request.completed` is written only for a non-2xx status (`< 200` or `>= 300`, so `302`/`304` stay visible), requests taking at least one second, and write methods (`POST`, `PUT`, `PATCH`, `DELETE`). `upstream.request.failed` and `upstream.request.cancelled` are always written.
- `workbench-server.jsonl` does not write `http.request.completed` for a healthy `< 1s` `GET 200` on the fixed-cadence poll routes (`/api/conversation-previews`, `/api/transcript/*/poll`, `/api/chat/ingress-confirmations`, `/api/frontend/sessions/*`, `.../sync`). Non-2xx, slow and write requests are kept.
- `workbench-ui-telemetry.jsonl` persists `warning`/`error` events and key fault events (SSE disconnect/reconnect, request failures, slow-render/stall alerts). Routine `info` events such as `ui.chat_scroll.*`, `ui.refresh.poll_completed*` and `ui.draft.sync.completed` are acknowledged to the renderer but not written, unless the event itself carries failure evidence: a non-2xx `status`/`http_status`, `ok === false`, an `error`/`error_code`, or a duration of at least one second (e.g. an info `network.fetch_completed` reporting a 503). `ui.ime.incident` is listed by exact name: the IME probe reports at info severity with no status and no duration, and its trail is the evidence an operator asks for after a report.
- `call.proxy.upstream_started|upstream_headers|upstream_body_started|upstream_body_completed` fold into the single `call.proxy.completed` / `call.proxy.upstream_failed` outcome record. A read route is only quiet while it is healthy and fast: any slow request (`>= 1000 ms`), non-2xx reply or failure still writes the outcome row, carrying `upstream_correlation_id` and `response_bytes`.

Set `HASHI_WORKBENCH_VERBOSE_LOGS=1` to restore the previous full-volume logging (all the rows above are written again).

The launcher explicitly sets `HASHI_WORKBENCH_OBSERVABILITY_DIR` to its private state log directory.

## 4. Content logging and redaction

Normal diagnostics do **not** require content logging. Enable content capture only for a deliberate troubleshooting session:

```text
HASHI_WORKBENCH_DEBUG_RUNTIME=1
HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING=1
```

Workbench debug configuration uses these canonical names only.

The shared sanitizer:

- redacts credential-like keys including camelCase variants such as `apiKey` and `sharedToken`;
- redacts bearer/API/bot-token patterns inside strings;
- sanitizes JSON-encoded strings structurally where possible;
- preserves Error diagnostic fields while sanitizing their values;
- sanitizes `Headers` and `URLSearchParams` rather than silently losing them;
- redacts actual binary values while preserving numeric size/count metrics such as `bytes`.

Do not add a second unsanitized logging path. Electron uses the same shared logger and sanitized console details.

## 5. Renderer telemetry

`src/uiObservability.js` installs:

- renderer session and client sequence IDs;
- bounded sessionStorage buffering (maximum 1,000 events);
- batches of up to 50 events;
- retry after delivery/persistence failure;
- interaction IDs for click/change/key/paste/drag actions;
- one content-free input-burst event for a typing sequence rather than one log record per character;
- same-origin API fetch correlation/trace/span headers;
- detailed fetch start/completed timing for user interactions and slow/error requests, plus bounded summaries for ordinary fast traffic;
- JavaScript error and unhandled rejection diagnostics;
- visibility, online/offline and focus lifecycle events;
- browser PerformanceObserver events when supported; ordinary event delay is summarized while stalls remain exact.

Renderer buffering persists to `sessionStorage` on a short coalesced timer rather than synchronously serializing the full buffer for every event. Page hide still forces a final persistence and delivery attempt.

The renderer posts batches to:

```text
POST /api/chat/unread-state/telemetry
```

The response must contain `persisted: true` and an `accepted_count` equal to the submitted batch. Anything else is treated as a failed delivery and retained for retry.

`src/uiInteractionOutcome.js` observes the bubbling outcome of keyboard/form/drop events. This records whether a handler consumed Enter/Escape/Tab and useful state hints such as a visible command picker without storing typed text.

## 6. Connection and chat decision telemetry

`connectionGraceFetch.js` logs the decisions that previously existed only in memory:

- configured/effective grace period and source;
- online/degraded/offline transitions;
- retry/backoff scheduling and skipped polls;
- cache updates and cached/synthetic fallbacks;
- Agent offline suppression during grace;
- queued chat creation, replay attempt, acceptance, retryable failure, permanent rejection, unknown outcome and connection-change discard.

The default connection grace is 15 seconds when the storage key is missing/null/empty. A literal configured `0` remains a valid way to disable grace.

`transcriptStatePolicy.js` records identity-only merge decisions, including provisional/final promotion, commentary promotion/suppression, optimistic acknowledgement, stale-revision suppression, command receipt/menu reconciliation, snapshot placement reason and session/transcript rotation. Message text is not included in these decision events.

`useConversationScroll.js` records programmatic `scrollTop` writes with reason and before/after positions, follow/read mode transitions, user gesture class, resize-follow behaviour and conversation-list anchor restoration.

Draft synchronization records a content-free latency breakdown for `save`, `delete`, `pull`, `batch_refresh`, migration, conflict resolution and post-send clear. The breakdown includes debounce wait, operation-queue wait, serialization, browser fetch, response parsing, server-store processing, local persistence and remote-draft-to-next-paint timing. Only scope/attachment counts and text length are recorded; draft text, scope tokens and attachment identities are never telemetry.

The roster-wide draft check is keyed by the stable connection, endpoint and Agent-ID set. Agent status/name refreshes do not repeat the same batch request, hidden Chat surfaces do not initiate it, and equivalent concurrent checks share one request. Content-free invalidation events remain the authoritative path for remote changes.

## 7. Server-wide request and performance tracing

Development and packaged servers start through `server/observed_index.js`.

The native Windows service launcher uses the same bootstrap. Browser correlation, trace, span and interaction identities are propagated as content-free headers on the Workbench-to-HASHI hop, so server and upstream timing can be joined without request bodies.

Before the existing route owner (`server/index.js`) is evaluated, the bootstrap wraps `express.json()` so it can record:

- receipt time before JSON parsing;
- body/query key counts after parsing;
- JSON parse errors and parse duration;
- AsyncLocalStorage request trace context.

After `server/index.js` is evaluated, the bootstrap replaces the historical outbound fetch observer with a trace-aware observer around the native fetch implementation. The observer:

- records method/target/status/content type/declared content length/duration;
- inherits the current AsyncLocalStorage correlation and trace IDs;
- never reads a response body when content logging is disabled;
- never consumes SSE responses;
- never consumes unknown-length or >1 MiB responses for logging;
- captures a bounded body only when content logging is enabled and the declared size is safe.

`HashiGatewayClient` resolves the active fetch implementation at request time so remote HASHI traffic uses the current observer instead of permanently capturing the startup wrapper.

`runtime_observability.js` records low-frequency event-loop delay (mean/p50/p95/p99/max), event-loop utilization, process CPU and memory, plus logger writer health.

## 8. SSE, PWA, Electron and domain operations

### SSE

Workbench event streams record authentication rejection, open/close duration, replay/reset decisions, delivered event identity/type, heartbeat count and writable backpressure indicators.

### PWA

Service-worker diagnostics cover registration skip/start/success/failure, update discovery, worker state changes, update-ready announcements, controller changes and activation requests.

### Electron

The Electron process records:

- every `ipcMain.handle` invocation, outcome/error code and duration;
- local readiness probe durations;
- renderer load start/DOM-ready/finish/stop/failure;
- BrowserWindow unresponsive/responsive, focus/blur, minimize/restore and close;
- packaged server import timing;
- application/process lifecycle events.

### Minato / Canvas / Preview

Existing domain logs remain the source of operation-specific detail. Minato additionally records prepare/rejection, approval checks, idempotent replay/conflict, queue-to-start time, execution duration and surface invalidation. Server HTTP tracing, SSE tracing and process health provide the common surrounding timeline for Canvas, Preview and Minato routes.

## 9. Diagnostics bundle

Generate a privacy-safe support bundle with:

```bash
npm run diagnostics:bundle
```

The bundle contains the tails of available JSONL logs, runtime/repository metadata and a manifest. Every log row is sanitized again during export and `debug_content` is removed by default.

To intentionally include content-bearing diagnostics from a troubleshooting session:

```bash
node scripts/export_diagnostics.mjs --include-content
```

Use `--out=<path>` or `--log-dir=<path>` when required.

## 10. Event naming and implementation rules

Use stable dotted names such as:

```text
connection.queue_enqueued
transcript.merge_decision
chat_scroll.programmatic_position
http.ingress.parsed
upstream.request.completed
runtime.health.sample
sse.connection.closed
pwa.worker_state_changed
ipc.invocation.completed
minato.operation.approval_checked
```

New instrumentation should normally record:

- what operation/decision occurred;
- stable identities and scope;
- reason/outcome/error code;
- counts/revisions/cursors/status;
- duration or queue time where meaningful;
- whether data was cached/degraded/retried.

Do not log secrets, arbitrary local file paths, complete user text, raw binary data or credentials as ordinary metadata.

## 11. Verification

The repository test suites include targeted contracts for:

- sanitizer coverage and async/durable writer behaviour;
- default 15-second connection grace and queue isolation;
- renderer telemetry persistence ACK behaviour;
- normal-traffic summary policy and slow/error detail thresholds;
- stable Agent-set draft refresh and concurrent batch coalescing;
- draft operation metrics that contain lengths/counts but no draft content;
- pre-handler JSON parse timing and AsyncLocalStorage trace context;
- prevention of logging-induced response consumption;
- existing transcript/command-menu/scroll/PWA/Electron contracts.

A local test after pulling should run at minimum:

```bash
npm run test:server
npm run test:ui-policy
npm run build
```

For a real diagnostic exercise, reproduce one healthy chat send, a 5–10 second network interruption with a queued send, a scroll-away/new-message/return sequence, one command menu interaction, and a deliberate renderer/network failure. Confirm that the resulting JSONL can reconstruct each timeline without needing chat contents.
