export function createMinatoSurfaceV3Provider({ surfaceService } = {}) {
  if (!surfaceService) throw new TypeError('Minato surface v3 provider requires a service');
  return Object.freeze({
    id: 'surface_v3',
    version: '3.0.0',
    health: () => true,
    tools: Object.freeze([{
      name: 'minato_surface_get_v3',
      description: 'Read the caller-scoped modular Minato surface and compatibility descriptors.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { project: { type: 'string', maxLength: 240 } },
      },
      outputSchema: { type: 'object' },
      permission: 'minato.surface.read',
      risk: 'read-sensitive',
      auditProjection: ({ args, result }) => ({
        argument_keys: Object.keys(args || {}).sort(),
        has_project: Boolean(args?.project),
        ...(result?.revision ? { result_revision: String(result.revision).slice(0, 160) } : {}),
        ...(result?.profile?.id ? { profile_id: String(result.profile.id).slice(0, 160) } : {}),
        ...(Array.isArray(result?.modules) ? { module_count: result.modules.length } : {}),
        ...(Array.isArray(result?.module_definitions)
          ? { module_definition_count: result.module_definitions.length }
          : {}),
      }),
      handler: (args, context) => surfaceService.getManifest({
        project: args?.project || context?.session?.active_project || '',
        caller: context?.caller,
        correlationId: context?.req?.hashiCorrelationId,
      }),
    }]),
  });
}
