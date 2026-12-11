import { registerComposerDraftBrowserSuite } from './helpers/composerDraftBrowserSuite.mjs';

// Hand-run entry for both engines at once (no per-case timer). CI runs the two
// per-engine files below instead, so each file stays inside the per-file case budget.
registerComposerDraftBrowserSuite(['chromium', 'webkit']);
