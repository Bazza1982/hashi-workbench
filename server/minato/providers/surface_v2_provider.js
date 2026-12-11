export function createMinatoSurfaceV2Provider({ surfaceService } = {}) {
  if (!surfaceService) throw new TypeError('Minato surface v2 provider requires a service');
  return Object.freeze({
    id: 'surface_v2', version: '2.0.0', health: () => true,
    tools: Object.freeze([{
      name: 'minato_surface_get_v2',
      description: 'Read the caller-scoped Minato surface with profiles and typed operations.',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: { project: { type: 'string', maxLength: 240 } },
      },
      outputSchema: { type: 'object' }, permission: 'minato.surface.read',
      risk: 'read-sensitive',
      auditProjection: ({ args, result }) => ({
        argument_keys: Object.keys(args || {}).sort(), has_project: Boolean(args?.project),
        ...(result?.revision ? { result_revision: String(result.revision).slice(0, 160) } : {}),
        ...(result?.profile?.id ? { profile_id: String(result.profile.id).slice(0, 160) } : {}),
        ...(Array.isArray(result?.operations) ? { operation_count: result.operations.length } : {}),
      }),
      handler: (args, context) => surfaceService.getManifest({
        project: args?.project || context?.session?.active_project || '',
        caller: context?.caller,
        correlationId: context?.req?.hashiCorrelationId,
      }),
    }]),
  });
}
