// A Hub-managed deployment runs on the community appliance: the platform ships
// every release and the customer never updates from GitHub. Reading the flag in
// one place keeps the API, the desktop shell and the tests agreeing on what
// "managed" means; unset (or any other value) is the private/local deployment
// and must keep every entry it has today.
export function hubManagedDeployment(env = process.env) {
  return String(env?.HASHI_HUB_MANAGED ?? '').trim() === '1';
}