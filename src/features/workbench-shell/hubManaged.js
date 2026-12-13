/**
 * Hub-managed deployments run on the community appliance: every release ships
 * with the platform, so the customer must not be offered the GitHub self-update
 * panel or the local desktop surface.
 *
 * `/api/system` answers `hub: { managed: true }` there; anything else (including
 * an older server that sends no `hub` block at all) is a private/local
 * deployment, which keeps every entry it has today.
 */
export function isHubManagedDeployment(system) {
  const managed = system?.hub?.managed;
  return managed === true || managed === 1 || String(managed).trim() === 'true';
}