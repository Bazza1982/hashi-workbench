# Recent chat ordering and reload recovery

## Confirmed cause

ChatMode previously called `conversationRows(agents, stateMap)` using only the
in-memory message arrays. The controller initializes `stateMap` as `{}` after
reload. Agents with no dated messages fall back to registry order. Existing
`workbench-order` stores the independent workspace panel order, not recent chat
activity. Reliable dated snapshots can reconstruct ordering; loading failures,
undated snapshots and acknowledged optimistic messages leave no persistent
ordering basis. No assumption about the user's live HASHI response is required
to demonstrate this frontend gap.

## Small, frontend-only correction

The shared controller now retains a local recent-activity index under
`workbench-chat-recency-v1:<encoded connection ID>`. Both desktop Chat Mode and
mobile Chats receive the same index. Each entry stores only agent ID, original
last known conversation time in milliseconds, and a transcript cursor when
provided. No message text, preview, file, token, endpoint or request ID is saved.
The workspace/registry ordering and selected-agent preference are unchanged.

The index supplies a sort time only: cached activity does not invent a preview
or a displayed message timestamp. Opening a chat, changing theme, status polling
and transient tool activity do not advance recency. Dated user messages and
formal replies do. Existing transcript timestamps are not replaced by load time.

When roster groups exist, the saved layout fixes group order and membership but
does not replace chat recency. `conversationRows()` remains recent-first, and the
roster projection partitions those rows into fixed groups while preserving their
relative order inside each group. A new user message or formal assistant reply
therefore promotes only within its current group; it never moves a group or
changes membership. The Agent Registry still uses the saved member order.

Composer drafts participate through separate, text-free activity metadata under
`workbench.composer-draft-activity.<scope>`. Local edits record their activity
time; a draft adopted from the Workbench draft service uses its authoritative
`updated_at`. Effective ordering uses the newer of message and draft activity,
while the displayed timestamp remains the real message timestamp. Clearing a
draft removes its activity metadata and returns the row to message recency. This
does not put draft keystrokes into the conversation recency index described below.

Unknown/initial connections never share a default bucket. Explicit connection
switches read that connection's index; existing runtime generation guards still
reject old-connection responses. Loading/errors and undated history preserve
known recency. A successful empty conversation removes stale activity. A proven
transcript cursor rewind, including one observed after reload, replaces the
cached high-water time with the new history's time. Absent cursors are not
mistaken for zero. A bounded snapshot with no proof of reset does not demote a
previously observed newer conversation.

Storage is versioned, validated and bounded to 512 agents per connection;
unknown/deleted IDs are pruned after a nonempty current registry is available.
Bad JSON or denied/quota-limited storage does not break live sorting. Writes
occur only when metadata changes, not on draft keystrokes or unchanged status.

This recency index is same-origin, same-browser storage and does **not** provide
cross-device conversation ordering. Unread/read watermarks are a separate
Workbench service-owned contract documented in `CHAT_EXPERIENCE.md`.
The Workbench server's separate conversation-preview index is also documented
there; it may store a bounded display summary, but never changes this text-free
browser recency contract.
A newly installed iPhone web app may have a different storage context from
Safari. On a fresh device the available server history must rebuild recency.
Clearing browser data clears this cache. A backend that replaces its timeline
without dated history or a detectable cursor rewind cannot be identified as a
reset by this frontend metadata alone. No full transcript cache, new API,
service worker, notification permission or HASHI runtime change is added.

## Reproducible validation

```
npm run test:ui-policy
npm run build
node scripts/chat_recency_smoke.mjs
node scripts/chat_experience_smoke.mjs
node scripts/browser_branding_smoke.mjs
```

The browser scripts use the existing Kasumi Playwright dependency with Chromium
installed and intercept synthetic API responses; they never contact live HASHI.
The recency smoke covers a real cold reload, all transcript requests failing,
successful undated history, fresh incoming messages, cursor rewind, successful
empty history, backend isolation/return and denied storage. Existing chat
scroll/typing/pin and new H-icon tests remain in the complete test suite.
