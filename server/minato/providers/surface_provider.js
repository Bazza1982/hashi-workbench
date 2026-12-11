export function createMinatoSurfaceProvider({ surfaceService } = {}) {
  if (!surfaceService || typeof surfaceService.getManifest !== 'function') {
    throw new TypeError('Minato surface provider requires a surface service');
  }
  const getSurface = {
    name: 'minato_surface_get',
    description: 'Read the semantic Minato operation surface for a project without UI geometry.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', maxLength: 240 },
      },
    },
    outputSchema: { type: 'object' },
    permission: 'minato.surface.read',
    risk: 'read-sensitive',
    auditProjection: ({ args, result }) => ({
      argument_keys: Object.keys(args || {}).sort(),
      has_project: Boolean(args?.project),
      ...(result?.revision ? { result_revision: String(result.revision).slice(0, 160) } : {}),
      ...(Array.isArray(result?.views) ? { view_count: result.views.length } : {}),
    }),
    handler: (args, context) => surfaceService.getManifest({
      project: args?.project || context?.session?.active_project || '',
      correlationId: context?.req?.hashiCorrelationId,
    }),
  };
  return Object.freeze({
    id: 'surface',
    version: '1.0.0',
    tools: Object.freeze([getSurface]),
    health: () => true,
  });
}
