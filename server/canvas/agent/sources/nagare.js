import { sha256Json } from '../canonical_json.js';

function stepKey(value) {
  return `step.${String(value || '').replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 140)}`;
}

export function createNagareSourceAdapter({ readWorkflow } = {}) {
  if (typeof readWorkflow !== 'function') {
    throw new TypeError('Nagare source adapter requires readWorkflow');
  }
  return {
    id: 'nagare/v1',
    version: '1.0.0',
    systems: ['nagare'],
    kinds: ['workflow'],
    canRead: () => true,
    readSnapshot: (source) => readWorkflow(source.id),
    getRevision: (snapshot) => snapshot.version || snapshot.revision || sha256Json(snapshot),
    getContentHash: (snapshot) => sha256Json({
      workflow_id: snapshot.workflow_id,
      name: snapshot.name,
      version: snapshot.version,
      description: snapshot.description,
      steps: snapshot.steps,
      pre_flight_questions: snapshot.pre_flight_questions,
    }),
    toAgentSpec(snapshot, { source }) {
      const steps = Array.isArray(snapshot.steps) ? snapshot.steps : [];
      const items = steps.map((step) => ({
        key: stepKey(step.id),
        kind: 'task',
        title: step.name || step.id,
        body: step.agent ? `Nagare role: ${step.agent}` : '',
        state: 'todo',
        stage: 'Workflow',
      }));
      for (const question of snapshot.pre_flight_questions || []) {
        items.push({
          key: `preflight.${String(question.key || 'question').replace(/[^A-Za-z0-9_.:-]/g, '-')}`,
          kind: 'note',
          title: question.question || question.key || 'Pre-flight question',
          body: question.required ? 'Required before the workflow starts.' : 'Optional pre-flight input.',
          stage: 'Pre-flight',
        });
      }
      const stepIds = new Set(steps.map((step) => String(step.id)));
      const relations = steps.flatMap((step) => (step.depends || [])
        .filter((dependency) => stepIds.has(String(dependency)))
        .map((dependency) => ({
          key: `depends.${stepKey(step.id)}.${stepKey(dependency)}`.slice(0, 160),
          from: stepKey(step.id),
          to: stepKey(dependency),
          relation: 'depends_on',
        })));
      return {
        schema: 'hashi_canvas_agent_spec/v1',
        intent: {
          title: snapshot.name || snapshot.workflow_id || source.id,
          summary: snapshot.description || 'Nagare workflow definition snapshot.',
          audience: 'workflow operators',
          tags: ['nagare', 'workflow'],
        },
        source,
        layout: {
          strategy: 'layered',
          direction: 'left_to_right',
          grouping: 'stage',
          preserve_existing_positions: true,
        },
        items,
        relations,
      };
    },
  };
}
