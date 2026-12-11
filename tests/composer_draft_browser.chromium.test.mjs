import { registerComposerDraftBrowserSuite } from './helpers/composerDraftBrowserSuite.mjs';

// One engine per file: the whole two-engine matrix in a single file exceeded the
// per-file case budget (WB_TEST_TIMEOUT_MS) even though every case passed.
registerComposerDraftBrowserSuite(['chromium']);
