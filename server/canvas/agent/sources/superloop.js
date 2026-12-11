import { sha256Json } from '../canonical_json.js';

function safeKey(value, fallback, maximum = 140) {
  const normalized = String(value || '')
    .replace(/[^A-Za-z0-9_.:-]/g, '-')
    .slice(0, maximum);
  return normalized || fallback;
}

function taskId(task, index) {
  return String(task.task_id || task.step_id || index);
}

function taskKey(task, index) {
  return `task.${safeKey(taskId(task, index), String(index + 1))}`.slice(0, 160);
}

function taskDependencies(task) {
  return Array.isArray(task.depends_on || task.dependencies)
    ? (task.depends_on || task.dependencies).map(String)
    : [];
}

function roleKey(value) {
  return `role.${safeKey(value, 'unassigned')}`.slice(0, 160);
}

function taskState(value) {
  if (['completed', 'done', 'accepted', 'closed'].includes(String(value).toLowerCase())) {
    return 'done';
  }
  if (['doing', 'running', 'in_progress', 'active'].includes(String(value).toLowerCase())) {
    return 'doing';
  }
  return 'todo';
}

function displayRole(value) {
  return String(value || 'Unassigned role')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase())
    .slice(0, 160);
}

function taskSemantics(snapshot, task, index) {
  const fromDescriptor = snapshot.semantics?.tasks?.[taskId(task, index)];
  const inline = task.canvas;
  if (!fromDescriptor && !inline) return null;
  return {
    ...(fromDescriptor || {}),
    ...(inline || {}),
    ...((inline?.approval || fromDescriptor?.approval)
      ? { approval: inline?.approval || fromDescriptor.approval }
      : {}),
  };
}

function taskBody(task, semantics) {
  const lines = [];
  if (task.owner) lines.push(`Owner: ${task.owner}`);
  const condition = semantics?.condition || task.condition;
  if (condition) lines.push(`Condition: ${condition}`);
  if (semantics?.approval?.approver_role) {
    lines.push(`Approver role: ${semantics.approval.approver_role}`);
  }
  if (task.required_evidence?.length) {
    lines.push(`Required evidence: ${task.required_evidence.join(', ')}`);
  }
  return lines.join('\n');
}

function projectionDiagnostics(snapshot) {
  const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
  const taskIds = new Set(tasks.map(taskId));
  const semanticTaskIds = Object.keys(snapshot.semantics?.tasks || {});
  const missingSemantics = tasks.filter((task, index) => !taskSemantics(snapshot, task, index)).length;
  const unknownDependencies = tasks.reduce((count, task) => count + taskDependencies(task)
    .filter((dependency) => !taskIds.has(String(dependency))).length, 0);
  const dependencyCount = tasks.reduce((count, task) => count + taskDependencies(task).length, 0);
  const retryCount = tasks.reduce((count, task, index) => (
    count + (taskSemantics(snapshot, task, index)?.retry_to || []).length
  ), 0);
  const unknownRetries = tasks.reduce((count, task, index) => (
    count + (taskSemantics(snapshot, task, index)?.retry_to || [])
      .filter((target) => !taskIds.has(String(target))).length
  ), 0);
  const unknownSemanticTasks = semanticTaskIds.filter((id) => !taskIds.has(id)).length;
  const diagnostics = [];
  if (!snapshot.semantics) {
    diagnostics.push({ code: 'SUPERLOOP_CANVAS_SEMANTICS_MISSING', count: tasks.length });
  } else if (missingSemantics) {
    diagnostics.push({ code: 'SUPERLOOP_CANVAS_SEMANTICS_PARTIAL', count: missingSemantics });
  }
  if (tasks.length > 1 && dependencyCount === 0 && retryCount === 0) {
    diagnostics.push({ code: 'SUPERLOOP_DEPENDENCIES_ABSENT', count: tasks.length });
  }
  if (unknownDependencies) {
    diagnostics.push({ code: 'SUPERLOOP_DEPENDENCY_UNRESOLVED', count: unknownDependencies });
  }
  if (unknownRetries) {
    diagnostics.push({ code: 'SUPERLOOP_RETRY_TARGET_UNRESOLVED', count: unknownRetries });
  }
  if (unknownSemanticTasks) {
    diagnostics.push({ code: 'SUPERLOOP_SEMANTICS_TASK_UNRESOLVED', count: unknownSemanticTasks });
  }
  return Object.freeze(diagnostics.map((diagnostic) => Object.freeze(diagnostic)));
}

export function createSuperloopSourceAdapter({ readSuperloop } = {}) {
  if (typeof readSuperloop !== 'function') {
    throw new TypeError('Superloop source adapter requires readSuperloop');
  }
  return {
    id: 'superloop/v1',
    version: '1.1.0',
    systems: ['superloop'],
    kinds: ['loop', 'recording', 'template'],
    canRead: () => true,
    readSnapshot: (source) => readSuperloop(source),
    getRevision: (snapshot) => snapshot.updated_at || snapshot.revision || sha256Json(snapshot),
    getContentHash: (snapshot) => sha256Json({
      id: snapshot.id,
      goal: snapshot.goal,
      status: snapshot.status,
      tasks: snapshot.tasks,
      semantics: snapshot.semantics,
    }),
    getDiagnostics: (snapshot) => projectionDiagnostics(snapshot),
    toAgentSpec(snapshot, { source }) {
      const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks.slice(0, 1000) : [];
      const stageById = new Map((snapshot.semantics?.stages || []).map((stage) => [stage.id, stage]));
      const stageOrder = new Map((snapshot.semantics?.stages || []).map((stage, index) => [stage.id, index]));
      const keys = new Map(tasks.map((task, index) => [taskId(task, index), taskKey(task, index)]));
      const orderedTasks = tasks.map((task, index) => ({
        task,
        index,
        semantics: taskSemantics(snapshot, task, index),
      })).sort((left, right) => {
        const leftStage = stageOrder.get(left.semantics?.stage) ?? 1000;
        const rightStage = stageOrder.get(right.semantics?.stage) ?? 1000;
        return leftStage - rightStage
          || (left.semantics?.order ?? left.index) - (right.semantics?.order ?? right.index)
          || left.index - right.index;
      });

      const roles = new Map((snapshot.semantics?.roles || []).map((role) => [role.id, role]));
      for (const task of tasks) {
        if (task.owner && !roles.has(task.owner)) {
          roles.set(task.owner, {
            id: task.owner,
            title: displayRole(task.owner),
            kind: 'agent',
          });
        }
      }
      for (const { semantics } of orderedTasks) {
        for (const roleId of [
          semantics?.approval?.requester_role,
          semantics?.approval?.approver_role,
        ].filter(Boolean)) {
          if (!roles.has(roleId)) {
            roles.set(roleId, { id: roleId, title: displayRole(roleId), kind: 'agent' });
          }
        }
      }

      const items = orderedTasks.map(({ task, index, semantics }) => {
        const stage = stageById.get(semantics?.stage)?.title
          || task.stage
          || semantics?.stage
          || 'Superloop';
        const item = {
          key: keys.get(taskId(task, index)),
          kind: semantics?.kind || 'task',
          title: String(task.title || task.summary || task.task_id || `Step ${index + 1}`).slice(0, 240),
          body: taskBody(task, semantics),
          state: taskState(task.status),
          stage,
        };
        if (item.kind === 'approval') {
          item.question = [semantics.approval.question || item.title, item.body]
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 4000);
          item.requester_key = roleKey(semantics.approval.requester_role);
          item.policy = {
            preset: semantics.approval.preset,
            ...(semantics.approval.approver_ref
              ? { approver_ref: semantics.approval.approver_ref }
              : {}),
          };
        }
        return item;
      });
      for (const role of roles.values()) {
        items.push({
          key: roleKey(role.id),
          kind: 'role',
          title: role.title,
          stage: 'Actors',
          ...(role.instructions ? { instructions: role.instructions } : {}),
          ...(role.agent_id ? { ref: { type: 'agent', id: role.agent_id } } : {}),
        });
      }

      const relations = tasks.flatMap((task, index) => (
        taskDependencies(task)
      ).filter((dependency) => keys.has(String(dependency))).map((dependency) => ({
        key: `depends.${safeKey(taskId(task, index), String(index + 1))}.${safeKey(dependency, 'unknown')}`.slice(0, 160),
        from: keys.get(taskId(task, index)),
        to: keys.get(String(dependency)),
        relation: 'depends_on',
      })));
      for (const { task, index, semantics } of orderedTasks) {
        for (const retryTarget of semantics?.retry_to || []) {
          if (!keys.has(String(retryTarget))) continue;
          relations.push({
            key: `retry.${safeKey(taskId(task, index), String(index + 1))}.${safeKey(retryTarget, 'unknown')}`.slice(0, 160),
            from: keys.get(taskId(task, index)),
            to: keys.get(String(retryTarget)),
            relation: 'related',
          });
        }
      }
      return {
        schema: 'hashi_canvas_agent_spec/v1',
        intent: {
          title: snapshot.semantics?.title || snapshot.title || snapshot.goal || snapshot.id || source.id,
          summary: snapshot.semantics?.summary || snapshot.goal || 'Superloop plan snapshot.',
          audience: 'orchestrators, workers, reviewers, and approvers',
          tags: ['superloop', 'workflow'],
        },
        source,
        layout: {
          strategy: 'layered',
          direction: snapshot.semantics?.layout?.direction || 'left_to_right',
          grouping: 'stage',
          preserve_existing_positions: true,
        },
        items: items.length ? items : [{
          key: 'superloop.summary',
          kind: 'note',
          title: snapshot.title || 'Superloop',
          body: snapshot.goal || 'No taskboard items are available.',
          stage: 'Superloop',
        }],
        relations,
      };
    },
  };
}
