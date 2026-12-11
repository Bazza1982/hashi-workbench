# Workbench testing policy

Use focused owner and direct-consumer tests for ordinary changes. Docs need
static checks; presentation needs its build/render boundary. Drafts, file
sharing, cache, notifications and native Electron are distinct scopes.
Run their browser/platform checks when that boundary changes. Record targeted
checks and results in each PR. For shared Node dependencies, shared test
infrastructure, or an unbounded refactor, request full CI if focused checks
cannot cover the risk. The designated CI Agent schedules routine and major
release runs, and reviews and schedules exception requests.

See [CI policy](../.github/CI_POLICY.md). CI makes pretest:ui-policy files
explicit in its component inventory; normal npm behavior is retained.
Same-environment unit cases are deduplicated; native/browser checks retain
their independent purposes. Missing selected results are failures.

## One bounded entry point

Every `node --test` entry and every `scripts/verify_*.mjs` browser check runs
through `scripts/run_node_tests.mjs`, which caps the V8 heap at 4 GB (for the
runner and the per-file children) and bounds each case with a timeout. This
exists because two runaway test processes reached ~57 GB and ~58 GB and took the
host's virtual memory with them. Run the scripts, not bare `node --test`, so a
bad case dies on its own; `tests/guards/test_memory_ceiling.test.mjs` fails if an
entry ever bypasses the wrapper. Workflows that call `node --test` directly run
on hosted CI runners and are outside this ceiling.
