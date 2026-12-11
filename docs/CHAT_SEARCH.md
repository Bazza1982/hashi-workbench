# Chat search — Workbench V1

Global and per-Agent search use one client/controller and one authenticated history service. Searches do not call a model, change the active HASHI Session, send a message, or acknowledge unread conversation high-water marks.

## Entry points and layouts

- The conversation sidebar has **Search agents or chat history…**. It searches agent names/IDs and messages for the selected HASHI connection, including accessible inactive agents.
- The current conversation header has a search button. It uses the same search with an Agent filter. Remove that filter to broaden the query without retyping it.
- `Ctrl/Cmd+K` opens global search while Chat Mode is visible. `Ctrl/Cmd+F` searches the displayed Agent. IME composition is never interpreted as a shortcut. Escape closes search; on compact historical previews it first returns to results.
- Wide (`>=1100px`) and regular (`760–1099px`) layouts replace the existing left conversation list with results. They do not add a new panel/column. Compact (`<=759px`) displays results and historical context as separate screens inside the existing Chats surface.
- Compact Back returns to the prior search/result list without putting queries into the URL. The four main navigation tabs remain unchanged. Viewport changes reuse the same search state.
- All seven existing themes use the existing design-system tokens. Search controls use 44px target heights. English, Japanese, Simplified Chinese and Traditional Chinese have complete new strings; other locales keep their previous text and fall back to English for search.

## Query and result behavior

Search is a literal phrase/sub-string match, case-insensitive, with no regex or model/semantic interpretation. Chinese, English, punctuation, `/commands`, code and Windows paths are accepted. The maximum query length is 256 characters. Input is debounced by 250ms and waits for IME composition to end.

Date filters use the device's local calendar dates, with an inclusive end date implemented as next local midnight (including daylight-saving transitions). Sender filters are Everyone, Me and Agent. Per-Agent searches can restrict to the current Session/context generation. Default scope includes earlier accessible sessions/generations.

A result represents one independently identified message, not every occurrence of the keyword. Excerpts surround the first match; all visible matches are safely highlighted. Results sort newest first; missing timestamps remain unknown. The client displays scanned/partial/complete states separately and pages results 40 at a time after the scan completes. Repeated independent messages are not deduplicated by equal text.

The results snapshot stays fixed after completion. Explicit **Refresh results** reruns it. Selecting a result pauses continued scanning and prevents its order changing while the result is read. Returning restores the keyword, filters, loaded result pages and scroll position.

## Historical context and unread protection

Selecting a result loads at most 20 messages before/after the target, bound to exact connection, Agent, Session, context generation and stable message identity. This is a **read-only history preview** in the conversation area, not a replacement runtime Session. It contains no composer, executable command menu, external image loading or current-session attachment fetches. Retained message text/code can be selected/copied. Attachments themselves are not part of this version's search.

The ordinary Agent panel stays mounted behind the history preview, preserving drafts/attachments. Its `transcriptVisible` flag is false while searching or previewing. The historical reader never enters the current transcript state or its unread acknowledgement path. Opening another Agent's historical result does not select that Agent for live execution. **Return to current conversation** explicitly opens that Agent's normal live conversation; normal read acknowledgement resumes only there.

Initial target positioning scrolls only the history reader. Wheel, touch, pointer or scrolling-key intent during a delayed load cancels automatic positioning. **Locate message** retries explicitly. New live messages and typing updates cannot change the historical reader's position. Closing search leaves an already opened history preview in place, rather than forcing a jump to latest.

## Sources, capability limits and truthful coverage

`server/chat_search_service.js` calls the existing shared-token HMAC Remote gateway. It first reads the Agent catalogue and Session capabilities. The native history contract is `limits.agent_history.version: "1.0"`; the older flat `agent_history_api_version` is also accepted. Search pages the owner-authorized `/api/v1/agents/:id/history` projection with its opaque older-history cursor. That projection spans active/archived Sessions and every retained context generation; it is not a filter over the browser's recent-message window. Older qualified Session API deployments retain the previous per-Session enumeration fallback.

When `agent_history_search` explicitly advertises version 1.0, POST and `literal_superset_v1`, a private JSON POST to `/api/v1/agents/:id/history/search` filters candidates at the PAO owner. Each native page examines at most 4,000 visible source messages or 8MiB of source text/content/metadata, returning at most 200 candidates. A continuation advances after the last examined message, including pages with no matches; query-bound signed cursors cannot be used for another query/owner/Agent or the ordinary history reader. Ambiguous markup/entities/media and Unicode assignments unknown to the Python runtime remain candidates. The existing FC still applies its renderer-specific exact literal match and privacy projection; this creates no second persistent index and no model request. Search text is kept out of upstream URLs and body content logs.

The first canonical matches can return before the primary transcript supplement; completed searches still include transcript-only command receipts. Each scan step yields its first matches promptly rather than waiting for all six page steps. The current-conversation filter keeps its required primary binding check.

The Session API can return hidden/internal records and private content metadata. The service explicitly projects only visible user/assistant message text and safe identity metadata, strips the existing private path envelope, and never forwards the raw Session content/metadata to the browser or content logger. The current authoritative Worker transcript projection supplements persisted transcript-only visible messages. This uses the existing reserved, read-only projection RPC, not arbitrary slash commands. An injected bounded JSON reader and native fetch prevent private raw Session responses being captured by a general upstream content logger.

**Limits are visible, not disguised as a complete search:**

- Older backends without qualified Session API support can search their current primary transcript only. The UI explains that older sessions are outside coverage.
- A HASHI deployment without the Agent history capability falls back to Session enumeration. If that older list reaches its advertised 100-session ceiling, coverage is marked incomplete; Workbench does not invent an upstream pagination contract.
- Read failures, history changes, missing primary projections, more than 256 agents, 2,000 upstream page reads, 5,000 matches, or the per-search memory budget produce incomplete/unavailable diagnostics. Authorization failures never trigger a broader or legacy fallback.
- Search covers retained records exposed by those authorized interfaces. Deleted history, hidden internal events, raw log files, other HASHI instances, Canvas/document contents, OCR and non-exposed legacy archives are not searched.
- The history projection remains a read-only source adapter rather than a new database, sidecar search engine or model dependency.

The service processes up to six page steps or approximately 1.5 seconds between bounded reads per continuation, with at most two active scan requests. Each individual upstream read has an 8-second abort deadline and a 16MiB byte ceiling even when Content-Length is absent/false. Search snippets/locators are held only in memory: at most eight search snapshots, at most 6MiB per snapshot, expiring after five idle minutes. No complete history or search index is written to disk. Search data is still private conversation data; ordinary access to Workbench must remain protected by the deployment's existing access controls.

## Endpoints and authority

All operations are POST JSON below `/api/chat/search`, require `X-Hashi-Chat-Search: 1`, and reject cross-site/same-site Fetch Metadata requests. Responses use `private, no-store`. No CORS grant, new pairing flow, local role system, user-supplied path or user-supplied upstream credential is introduced.

| Operation | Request fields in addition to `connection_id` | Result |
|---|---|---|
| `query` | `query`, optional `agent_id`, `sender`, `from_ms`, `to_ms`, `current_only` | Opaque `search_id`, first result page, progress/coverage |
| `continue` | `search_id` | Next bounded scan step and updated first page |
| `page` | `search_id`, validated `offset` | Results from the existing snapshot |
| `context` | `search_id`, `result_id` | Reauthorized, read-only context for a recorded hit |
| `cancel` | `search_id` | Abort reads and discard the memory snapshot |

Every operation is fenced against the selected connection ID, remote URL, Workbench client identity and a non-exposed credential digest. Context is independently re-read/re-authorized; an edited/deleted/hidden result can become unavailable instead of returning stale stored bodies. UI queries and context requests have independent epochs/abort controllers, so late results cannot overwrite a newer query, selected message or replacement connection. A remote URL change also replaces the UI search controller.

Diagnostics record event/query length, scope IDs, page/match counts, duration, partial-coverage reasons, selection and scroll outcomes. Keywords/snippets/bodies are not included in search diagnostic events, HTTP query strings or persistent browser search history. Search HTTP request bodies are excluded from the legacy optional debug-content logger.

## Tests and local acceptance

From a clean checkout, using the repository's supported Node/npm environment:

```powershell
npm ci
npm run test:search
npm run test:server
npm run test:ui-policy
npm run build
```

`test:search` covers literal/CJK/path matching, date boundaries, result identities, cursor pages beyond the 100-Session legacy ceiling, historical generations, inactive agents, source caps, revocation, authorization failure, byte limits, cancellation, query/context races, IME debounce, paging, metadata privacy and actual React ChatMode/ChatTranscript unread/draft isolation in all three layout modes. It includes a real loopback HTTP/HMAC integration test with synthetic upstream records.

A separate real-browser smoke script runs the actual App and production CSS with intercepted synthetic HTTP fixtures only:

```powershell
npx playwright install chromium
npm run test:e2e:chat-search
```

An installed Chrome/Chromium can be selected with `PLAYWRIGHT_CHROMIUM_EXECUTABLE`. Screenshots and results default to `test-results/chat-search/`; `SEARCH_TEST_OUTPUT` overrides it. Tests do not need HASHI or your actual chat data. The browser smoke exercises 1440×900, 1024×768, 390×844 and 320×740, result/context layouts, delayed positioning cancellation, native Back, viewport changes and absence of runtime writes.

For real local acceptance: search a phrase older than the visible transcript; open an archived-session result; leave an unsent draft, search, then return; keep an Agent generating while reading an old result; check unread counts; search in both desktop and phone layouts; use an iPad split window; interrupt the connection, rotate/switch the connection, and verify late results are rejected. A capability/partial-history warning is actionable information, not “no matches”.
