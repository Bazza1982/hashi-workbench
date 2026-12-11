# PR 51 operation counts

Baseline: 5811dced803971c32d6f79124a11c1e8ea7a9a58. Each cell is before -> after, summed across two tabs except peak queue depth. Storage counts are calls, including unchanged-value calls. Idle window is 1.2 seconds after debounce settles.

| Mode / scenario | Reads | Peak queue (active included) | Storage calls | Notifications | AgentPanel executions | Textarea style writes | Layouts | Style recalcs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| normal:two-tab-idle-1200ms | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |
| normal:50-events-held-read-IME | 102 -> 4 | 52 -> 1 | 519 -> 11 | 104 -> 3 | 108 -> 7 | 2 -> 2 | 4 -> 4 | 6 -> 6 |
| normal:hidden-background-reception | 4 -> 4 | 2 -> 1 | 25 -> 8 | 5 -> 4 | 6 -> 5 | 2 -> 2 | 4 -> 4 | 4 -> 4 |
| normal:visible-catch-up | 1 -> 1 | 1 -> 1 | 5 -> 2 | 1 -> 0 | 1 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |
| power:two-tab-idle-1200ms | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |
| power:50-events-held-read-IME | 102 -> 4 | 52 -> 1 | 520 -> 11 | 104 -> 3 | 108 -> 7 | 2 -> 2 | 4 -> 4 | 6 -> 6 |
| power:hidden-background-reception | 4 -> 4 | 2 -> 1 | 23 -> 8 | 5 -> 4 | 7 -> 6 | 2 -> 2 | 4 -> 4 | 4 -> 4 |
| power:visible-catch-up | 1 -> 1 | 1 -> 1 | 5 -> 0 | 1 -> 0 | 1 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |
| high:two-tab-idle-1200ms | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |
| high:50-events-held-read-IME | 102 -> 4 | 52 -> 1 | 519 -> 11 | 104 -> 3 | 107 -> 7 | 2 -> 2 | 4 -> 4 | 6 -> 6 |
| high:hidden-background-reception | 4 -> 4 | 2 -> 1 | 23 -> 8 | 5 -> 4 | 7 -> 6 | 2 -> 2 | 4 -> 4 | 4 -> 4 |
| high:visible-catch-up | 1 -> 1 | 1 -> 1 | 5 -> 0 | 1 -> 0 | 1 -> 0 | 0 -> 0 | 0 -> 0 | 0 -> 0 |

No mutations were sent by these observation scenarios. The separate real attachment-write test requires two mutations in FIFO order. See [measurement scope and physical-device limits](pr51-followup.md).
