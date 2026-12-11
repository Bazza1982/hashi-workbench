import fs from 'node:fs';
import path from 'node:path';

import { CanvasAgentError } from '../errors.js';
import {
  normalizeSuperloopCanvasSemantics,
  normalizeSuperloopTaskCanvasSemantics,
} from './superloop_semantics.js';

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

function contained(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

function readJson(filePath, fallback = null, containmentRoot = path.dirname(filePath)) {
  if (!fs.existsSync(filePath)) return fallback;
  const root = fs.realpathSync(containmentRoot);
  const resolved = fs.realpathSync(filePath);
  if (!contained(root, resolved)) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'The Superloop source file escaped its registered directory.',
      { status: 403 },
    );
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) {
    throw new CanvasAgentError(
      'CANVAS_SOURCE_UNAVAILABLE',
      'The Superloop source is unavailable or exceeds the safe read limit.',
      { status: 503 },
    );
  }
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

function safeTasks(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 1000).map((task, index) => ({
    task_id: String(task.task_id || task.step_id || `step-${index + 1}`).slice(0, 160),
    title: String(task.title || task.summary || `Step ${index + 1}`).slice(0, 240),
    owner: String(task.owner || task.owner_agent || '').slice(0, 160),
    status: String(task.status || 'pending').slice(0, 40),
    depends_on: Array.isArray(task.depends_on || task.dependencies)
      ? (task.depends_on || task.dependencies)
        .map((item) => String(item).slice(0, 160))
        .slice(0, 1000)
      : [],
    required_evidence: Array.isArray(task.required_evidence)
      ? task.required_evidence.map((item) => String(item).slice(0, 240)).slice(0, 64)
      : [],
    ...(task.phase || task.stage
      ? { stage: String(task.phase || task.stage).slice(0, 160) }
      : {}),
    ...(task.condition
      ? { condition: String(task.condition).slice(0, 2000) }
      : {}),
    ...(task.canvas
      ? { canvas: normalizeSuperloopTaskCanvasSemantics(task.canvas) }
      : {}),
  }));
}

function templateSlug(value) {
  const normalized = String(value || '').trim().replace(/^superloop:/, '');
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(normalized) ? normalized : '';
}

export function createSuperloopSourceReader({ root } = {}) {
  const rootValue = String(root || '').trim();
  if (!rootValue) throw new TypeError('Superloop source reader requires root');
  const sourceRootCandidate = path.resolve(rootValue);
  if (!fs.existsSync(sourceRootCandidate) || !fs.statSync(sourceRootCandidate).isDirectory()) {
    throw new TypeError('Superloop source reader root is unavailable');
  }
  const sourceRoot = fs.realpathSync(sourceRootCandidate);
  return function readSuperloop(source) {
    const id = String(source?.id || '');
    if (!SOURCE_ID.test(id)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Superloop source ID is invalid.');
    }
    const kindDirectory = source.kind === 'recording'
      ? 'recordings'
      : source.kind === 'template'
        ? 'templates'
        : 'loops';
    const kindRoot = path.resolve(sourceRoot, kindDirectory);
    const directoryCandidate = path.resolve(kindRoot, id);
    if (!directoryCandidate.startsWith(`${kindRoot}${path.sep}`)) {
      throw new CanvasAgentError('CANVAS_PERMISSION_DENIED', 'Superloop source traversal was denied.');
    }
    if (!fs.existsSync(directoryCandidate) || !fs.statSync(directoryCandidate).isDirectory()) {
      throw new CanvasAgentError(
        'CANVAS_SOURCE_UNAVAILABLE',
        'The requested Superloop source is unavailable.',
        { rpcMessage: 'NOT_FOUND', status: 404 },
      );
    }
    const directory = fs.realpathSync(directoryCandidate);
    if (!contained(kindRoot, directory)) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'The Superloop source directory escaped its registered root.',
        { status: 403 },
      );
    }
    const state = readJson(path.join(directory, 'state.json'), {}, directory);
    let semanticsPath = path.join(
      directory,
      source.kind === 'template' ? 'canvas.template.json' : 'canvas.json',
    );
    let semanticsValue = readJson(semanticsPath, null, directory);
    let semanticsOrigin = semanticsValue === null ? '' : source.kind;
    if (semanticsValue === null && source.kind === 'loop') {
      const inheritedTemplate = templateSlug(state.source_template);
      if (inheritedTemplate) {
        semanticsPath = path.join(
          sourceRoot,
          'templates',
          inheritedTemplate,
          'canvas.template.json',
        );
        semanticsValue = readJson(
          semanticsPath,
          null,
          path.join(sourceRoot, 'templates'),
        );
        semanticsOrigin = semanticsValue === null ? '' : 'template';
      }
    }
    const semantics = normalizeSuperloopCanvasSemantics(semanticsValue);
    // F109: a missing taskboard used to default to [] , which is an Array and
    // therefore masked the state.candidate_steps / state.tasks fallback. Use a
    // null default so "missing" is distinguishable from "present but empty".
    const taskboard = readJson(
      path.join(directory, source.kind === 'template'
        ? 'taskboard.template.json'
        : 'taskboard.json'),
      null,
      directory,
    );
    const tasks = safeTasks(
      Array.isArray(taskboard)
        ? taskboard
        : state.candidate_steps || state.tasks || taskboard?.tasks || [],
    );
    const stat = fs.statSync(directory);
    const semanticsTimestamp = semantics && fs.existsSync(semanticsPath)
      ? fs.statSync(semanticsPath).mtime
      : stat.mtime;
    const updatedAt = semanticsTimestamp > stat.mtime ? semanticsTimestamp : stat.mtime;
    return {
      id,
      title: String(state.title || semantics?.title || '').slice(0, 240),
      goal: String(
        state.goal || state.intent_summary || semantics?.summary || '',
      ).slice(0, 4000),
      status: String(state.status || 'snapshot').slice(0, 40),
      updated_at: String(state.updated_at || updatedAt.toISOString()).slice(0, 80),
      tasks,
      semantics,
      ...(semanticsOrigin ? { semantics_origin: semanticsOrigin } : {}),
    };
  };
}
