const PROVIDER_TOOL_NAMES = Object.freeze({
  project: Object.freeze([
    'project_list',
    'project_get_state',
    'project_switch',
  ]),
  shimanto_compat: Object.freeze([
    'shimanto_get_current_phase',
    'shimanto_list_phases',
    'shimanto_transition_phase',
  ]),
  nagare: Object.freeze([
    'nagare_list_workflows',
    'nagare_get_workflow_dag',
    'nagare_get_run_status',
    'nagare_update_step_status',
  ]),
  artefact: Object.freeze([
    'artefacts_list',
    'artefacts_create',
    'artefacts_read',
    'artefacts_link',
    'artefacts_kasumi_call',
  ]),
  activity: Object.freeze([
    'log_query',
    'log_append',
    'log_project_chat',
    'chat_send',
    'chat_get_history',
    'chat_poll',
  ]),
  core: Object.freeze([
    'docs_list',
    'docs_read',
  ]),
});

/**
 * Turn the original Minato tool catalogue into independently owned providers
 * without changing a tool object, name, schema, handler, or list order.
 *
 * This compatibility seam lets each owner move out of minato_mcp.js at its
 * own pace while old MCP clients continue to see the exact v1 catalogue.
 */
export function createLegacyRuntimeProviders(tools) {
  if (!Array.isArray(tools)) {
    throw new TypeError('Legacy Minato tools must be an array');
  }
  const byName = new Map();
  for (const tool of tools) {
    const name = String(tool?.name || '').trim();
    if (!name || byName.has(name)) {
      throw new Error(`Legacy Minato tool catalogue contains an invalid duplicate '${name}'`);
    }
    byName.set(name, tool);
  }

  const assigned = new Set();
  const providers = Object.entries(PROVIDER_TOOL_NAMES).map(([id, names]) => {
    const providerTools = names.map((name) => {
      const tool = byName.get(name);
      if (!tool) throw new Error(`Legacy Minato tool '${name}' is missing`);
      assigned.add(name);
      return tool;
    });
    return Object.freeze({
      id,
      required: true,
      version: id === 'shimanto_compat' ? '1.0.0-compat' : '1.0.0',
      tools: Object.freeze(providerTools),
      health: () => true,
    });
  });

  const unassigned = [...byName.keys()].filter((name) => !assigned.has(name));
  if (unassigned.length) {
    throw new Error(`Legacy Minato tools have no provider owner: ${unassigned.join(', ')}`);
  }
  return Object.freeze(providers);
}

export const LEGACY_MINATO_PROVIDER_TOOL_NAMES = PROVIDER_TOOL_NAMES;
