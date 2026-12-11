// The real Minato workflow run renderer, mounted on its own so the run-detail
// dialog can be exercised when its optional artefact list fails. Every API it
// calls is answered by the fixture server; nothing here talks to a HASHI
// instance or a real Workflow run.
import React from 'react';
import { createRoot } from 'react-dom/client';

import { OFFICIAL_MINATO_RENDERERS } from '../../src/features/minato-mode/modules/officialRenderers.jsx';
import { getMinatoText } from '../../src/features/minato-mode/minatoText.js';

// Two runs, so a test can leave one run's read in flight and then open the next
// one in the same view.
const RUN_TITLES = ['Release board', 'Follow-up board'];
const RUN_IDS = [
  'wr-00000000-0000-4000-8000-000000000001',
  'wr-00000000-0000-4000-8000-000000000002',
];
const renderer = OFFICIAL_MINATO_RENDERERS
  .find((record) => record.renderer_kind === 'hashi.workflow').renderer;

const module = {
  id: 'module-workflow-runs',
  semantic_role: 'workflow_runs',
  payload: {
    items: RUN_IDS.map((runId, index) => ({
      id: `workflow-run-${index + 1}`,
      title: RUN_TITLES[index],
      status: 'paused',
      metadata: {
        run_id: runId,
        package_sha256: 'a'.repeat(64),
        step_count: 2,
        completed_step_count: 1,
        mode: 'dry_run',
      },
      actions: [],
    })),
  },
};

createRoot(document.getElementById('root')).render(
  <div className="minato-surface">
    {React.createElement(renderer, {
      module,
      language: 'en',
      text: getMinatoText('en'),
      host: { invoke() {} },
      operations: new Map(),
    })}
  </div>,
);